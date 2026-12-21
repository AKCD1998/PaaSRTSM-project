"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const express = require("express");
const request = require("supertest");
const XLSX = require("xlsx");
const { createStockCount004Router, formatWorkbook } = require("../apps/admin-api/src/routes/stock-count-jobs-004");

const basePath = "/api/stock-count-jobs-004";
const runId = "12345";
const submitKey = "fixture-stock-count-004-submitter";
const receiverKey = "fixture-stock-count-004-receiver";
const xlsxType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

test("004 corrects Ada categories in an issued snapshot before queuing reviewed H", async () => {
  function product(id, name, category, reviewReasons = []) {
    return {
      stockCode: id, productCode: "IC-" + id, barcode: "8850000000" + id,
      name, category, subtype: "เดิม", unit: "กล่อง", quantity: "12", reviewReasons,
    };
  }
  const snapshot = {
    branch_code: "004", warehouse_code: "001", count_month: "2026-12", sync_run_id: runId,
    captured_at: "2026-12-08T00:41:22.091Z",
    summary: { includedCount: 8, reviewCount: 3, categories: { สามัญ: 0, ปกติ: 3, เภสัช: 2 } },
    rows: [
      product("001", " เภสัช ยาหนึ่ง", "ปกติ"),
      product("002", "เภสัช\tยาสอง", null, ["category"]),
      product("003", "ปกติ ครีมหนึ่ง", "เภสัช"),
      product("004", "สามัญ พลาสเตอร์", "ปกติ"),
      product("005", "ยาเดิม", "เภสัช"),
      product("006", "เภสัชภัณฑ์หนึ่ง", "ปกติ"),
      product("007", "เภสัช ยารอตรวจยอด", null, ["category", "quantity"]),
      product("008", "ไม่มีคำนำหน้า", null, ["category"]),
    ],
  };
  const raw = structuredClone(snapshot);
  let queued;
  const db = {
    async query(sql, args) {
      if (sql.includes("FROM ingest.stock_count_snapshots")) {
        assert.deepEqual(args, [runId, "2026-12", "004"]);
        return { rows: [snapshot] };
      }
      if (sql.includes("FROM ingest.stock_count_catalog_confirmed") ||
          (sql.includes("SELECT 1 FROM ingest.stock_count_jobs_004") && sql.includes("catalogue"))) return { rows: [], rowCount: 0 };
      assert.match(sql, /^INSERT INTO ingest\.stock_count_jobs_004 /);
      assert.equal(queued, undefined);
      queued = JSON.parse(args[2]);
      return {
        rowCount: 1,
        rows: [{
          job_id: args[0], source_sha256: args[1], payload: queued,
          phase: "preview", status: "queued",
        }],
      };
    },
  };
  const app = express();
  app.use(basePath, createStockCount004Router({
    db, config: { stockCount004JobSubmitKey: submitKey, stockCount004JobReceiverKey: receiverKey },
  }));
  const api = request(app);
  const effective = (await api.get(basePath + "/snapshot/" + runId)
    .set("X-Stock-Count-Job-Key", submitKey).expect(200)).body;
  assert.deepEqual(effective.rows.map(row => row.category), [
    "เภสัช", "เภสัช", "ปกติ", "สามัญ", "เภสัช", "ปกติ", "เภสัช", null,
  ]);
  assert.deepEqual(effective.rows.map(row => row.reviewReasons), [
    [], [], [], [], [], [], ["quantity"], ["category"],
  ]);
  assert.deepEqual(effective.summary, {
    includedCount: 8, reviewCount: 2, categories: { สามัญ: 1, ปกติ: 2, เภสัช: 3 },
  });
  assert.deepEqual(snapshot, raw);

  const book = XLSX.read(formatWorkbook(effective, "เภสัช"), { type: "buffer" });
  const sheet = book.Sheets["เภสัช"];
  const bySku = { "IC-001": 0, "IC-002": 19, "IC-005": 12 };
  for (let row = 3; row <= 5; row++) {
    assert.equal(sheet["F" + row].v, 12);
    const sku = sheet["B" + row].v;
    assert.ok(Object.hasOwn(bySku, sku));
    sheet["H" + row] = { t: "n", v: bySku[sku] };
  }
  function submit() {
    return api.post(basePath + "?runId=" + runId)
      .set("X-Stock-Count-Job-Key", submitKey).set("Content-Type", xlsxType)
      .send(XLSX.write(book, { type: "buffer", bookType: "xlsx" }));
  }
  sheet.F3.v = 13;
  await submit().expect(422);
  assert.equal(queued, undefined);
  sheet.F3.v = 12;
  const result = await submit().expect(201);
  assert.equal(result.body.syncRunId, runId);
  assert.equal(result.body.heldCount, 0);
  assert.equal(queued.files.length, 1);
  assert.equal(queued.files[0].category, "pharmacy");
  assert.deepEqual(Object.fromEntries(queued.files[0].records.map(record => [
    record.sku, Number(record.quantity),
  ])), bySku);
  assert.deepEqual(snapshot, raw);
});
