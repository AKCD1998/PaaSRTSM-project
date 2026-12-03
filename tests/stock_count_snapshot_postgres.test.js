"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const supertest = require("supertest");
const { Pool } = require("pg");
const { createApp } = require("../apps/admin-api/src/server");
const { loadConfig } = require("../apps/admin-api/src/config");
const { signSessionToken } = require("../apps/admin-api/src/auth/session");

const testUrl = process.env.STOCK_COUNT_SNAPSHOT_TEST_URL;
test("warehouse snapshot HTTP intake and admin read on Postgres", { skip: !testUrl }, async () => {
  const target = new URL(testUrl);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.username, "stockcount_fixture");
  assert.equal(target.pathname, "/stockcount_snapshot_test");
  const db = new Pool({ connectionString: testUrl });
  const migration = readFileSync(join(__dirname, "..", "migrations", "097_add_stock_count_snapshots.sql"), "utf8");
  try {
    // Fresh, isolated DB. Use the production sync-run column types required by this route.
    await db.query("CREATE SCHEMA ingest; CREATE TABLE ingest.sync_runs (" +
      "sync_run_id bigint PRIMARY KEY, branch_code text, source_name text," +
      "status text, apply_status text, finished_at timestamptz, sync_type text)");
    await db.query(migration);
    await db.query("INSERT INTO ingest.sync_runs VALUES " +
      "(2561,'005','adapos_sync','success','applied',now()-interval '20 seconds','adapos_branch_005')," +
      "(2562,'003','adapos_sync','success','applied',now()-interval '20 seconds','adapos_branch_005')," +
      "(2563,'005','adapos_sync','success','waiting',now()-interval '20 seconds','adapos_branch_005')");

    const upload = "/api/sync/stock-count-snapshots";
    const read = "/api/admin/stock-count-snapshots";
    const key = "test-only-stock-count-upload-key-005001";
    const config = loadConfig({
      NODE_ENV: "test", DATABASE_URL: testUrl, AUTH_JWT_SECRET: "test-stockcount-snapshot-session",
      STOCK_COUNT_005_RETAIL_UPLOAD_KEY: key,
    });
    const { app } = createApp({ config, db });
    const http = supertest(app);
    const signIn = role => config.cookieName + "=" + signSessionToken({ sub: role, role }, config);
    const payload = {
      syncRunId: "2561", branchCode: "005", warehouseCode: "001", countMonth: "2026-12",
      source: "ada_stock_card", machine: "POSSRV", instance: "SQLEXPRESS", database: "AdaAcc",
      capturedAt: new Date().toISOString(), sourceRowCount: 5,
      rows: [
        { stockCode: "P1", productCode: "P1", barcode: "000003", name: "ทดสอบ", unit: "ขวด", category: "สามัญ", subtype: "ทดสอบ", quantity: "-2.50" },
        { stockCode: "P2", productCode: "P2", barcode: "000002", name: "ทดสอบ", unit: "ขวด", category: "ปกติ", subtype: null, quantity: "10" },
        { stockCode: "P3", quantity: "0.00" },
        { stockCode: "P4", quantity: null, unknownMovementCount: 1 },
        { stockCode: "P5", productCode: "P5", barcode: "000005", name: "ทดสอบ", unit: "ขวด", category: null, subtype: null, quantity: "1" },
      ],
    };
    const send = body => http.post(upload).set("X-Stock-Count-Upload-Key", key).send(body);
    await http.post(upload).send(payload).expect(401);
    await send({ ...payload, warehouseCode: "002" }).expect(400);
    await send({ ...payload, syncRunId: "2562" }).expect(409);
    await send({ ...payload, syncRunId: "2563" }).expect(409);
    await send({ ...payload, sourceRowCount: 3 }).expect(400);
    await send({ ...payload, capturedAt: "2026-02-31T14:05:00+07:00" }).expect(400);
    await send({ ...payload, rows: [payload.rows[0], payload.rows[0], ...payload.rows.slice(2)] }).expect(400);

    const saved = await send(payload).expect(201);
    assert.deepEqual(saved.body.summary, {
      sourceRowCount: 5, includedCount: 4, excludedZeroCount: 1, negativeCount: 1,
      reviewCount: 2, categories: { สามัญ: 1, ปกติ: 1, เภสัช: 0 },
    });
    const repeated = await send({ ...payload, rows: [...payload.rows].reverse() }).expect(200);
    assert.equal(repeated.body.replayed, true);
    assert.equal(repeated.body.payload_sha256, saved.body.payload_sha256);
    const altered = { ...payload, rows: [{ ...payload.rows[0], quantity: "-3" }, ...payload.rows.slice(1)] };
    await send(altered).expect(409);

    await http.get(read).expect(401);
    await http.get(read).set("Cookie", signIn("branch")).expect(403);
    const list = await http.get(read).set("Cookie", signIn("admin")).expect(200);
    assert.equal(list.body.snapshots.length, 1);
    assert.equal(list.body.snapshots[0].rows, undefined);
    const detail = await http.get(read + "/2561").set("Cookie", signIn("admin")).expect(200);
    assert.deepEqual(detail.body.rows.map(row => [row.stockCode, row.quantity]), [
      ["P1", "-2.5"], ["P2", "10"], ["P4", null], ["P5", "1"],
    ]);
    assert.equal(detail.body.rows[0].barcode, "000003");
    assert.deepEqual(detail.body.rows[1].reviewReasons, []);
    assert.ok(detail.body.rows[2].reviewReasons.includes("quantity"));
    assert.deepEqual(detail.body.rows[3].reviewReasons, ["category"]);
  } finally {
    await db.end();
  }
});
