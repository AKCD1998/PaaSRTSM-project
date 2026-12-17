"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const express = require("express");
const XLSX = require("xlsx");
const request = require("supertest");
const { registerIssuedWorkbooks } = require("../apps/admin-api/src/routes/stock-count-issued-workbooks");
const { matchRead } = require("../apps/admin-api/src/auth/automation-read-catalog");
const { principal } = require("../apps/admin-api/src/auth/automation-read");

const cutoff = "2026-12-15T21:14:25+07:00";
const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const scope = { branch: "001", warehouse: "001" };
const snapshot = { sync_run_id: "2632", captured_at: cutoff, rows: [
  { category: "สามัญ", productCode: "IC-004678", barcode: "8850000000001",
    name: "สามัญ ทดสอบ", unit: "กล่อง", quantity: "6", reviewReasons: [] },
] };

function workbook(frozen = 6, h = null) {
  const filled = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["สาขา 001 คลัง 001 Retail | สามัญ | ใบนับเก็บตก"],
    ["ลำดับ", "รหัส", "ชื่อสินค้า", "BARCODE", "หน่วย", "จำนวน", "ประเภท", "รวม"],
    [1, "IC-004678", "สามัญ ทดสอบ", "8850000000001", "กล่อง", frozen, "อาหาร", h],
  ]);
  XLSX.utils.book_append_sheet(filled, sheet, "สามัญ");
  filled.Workbook = { Names: [
    { Name: "_SC_RUN", Ref: '"2632"' },
    { Name: "_SC_CUTOFF", Ref: '"' + cutoff + '"' },
  ] };
  return XLSX.write(filled, { type: "buffer", bookType: "xlsx" });
}

test("issued copies round-trip byte-for-byte; reject changed F, count results and ambiguous scans", async () => {
  const app = express();
  app.use((req, _res, next) => {
    if (req.get("X-Test-Automation-Key") === "reader") req[principal] = { isAutomationRead: true };
    next();
  });
  let saved;
  let ambiguous = false;
  const db = { query: async (sql, args) => {
    assert.deepEqual(args.slice(0, 2), ["001", "001"]);
    if (sql.startsWith("INSERT")) {
      if (saved) return { rowCount: 0, rows: [] };
      saved = {
        sha256: args[2], runId: args[3], category: args[4], edition: args[5],
        cutoff: args[6], rows: args[7], pageRows: args[8], workbook: args[9],
      };
    }
    if (sql.startsWith("SELECT workbook FROM")) assert.equal(args[2], saved.sha256);
    const rows = saved ? (ambiguous ? [saved, saved] : [saved]) : [];
    return { rowCount: rows.length, rows };
  } };
  registerIssuedWorkbooks(app, {
    db, scope, authorize: (req, res, next) => (req.get("X-Stock-Count-Job-Key") === "fixture" ? next() : res.sendStatus(401)),
    snapshotForRun: async runId => runId === "2632" ? snapshot : undefined,
  });
  const root = "/issued-workbooks";
  const http = request(app);
  const upload = data => http.post(root + "?runId=2632&category=common&edition=catchup")
    .set("X-Stock-Count-Job-Key", "fixture").set("X-Stock-Count-Page-Rows", "1").type(type).send(data);
  const lookup = () => http.get(root).set("X-Stock-Count-Job-Key", "fixture")
    .query({ category: "common", edition: "catchup", cutoff, pages: "1", rows: "1" });
  await http.get(root).expect(401);
  await lookup().expect(404);
  await upload(workbook(64)).expect(422);
  await upload(workbook(6, 7)).expect(422);
  const bytes = workbook();
  const issued = await upload(bytes).expect(201);
  const hash = issued.body.sha256;
  await upload(bytes).expect(200);
  assert.equal((await lookup().expect(200)).body.sha256, hash);
  const response = await http.get(root + "/" + hash).set("X-Stock-Count-Job-Key", "fixture")
    .buffer(true).parse((res, done) => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    }).expect(200);
  assert.deepEqual(response.body, bytes);
  assert.equal(matchRead("GET", "/api/stock-count-jobs-001/issued-workbooks/" + hash).area, "inventory");
  assert.equal(matchRead("POST", "/api/stock-count-jobs-001/issued-workbooks"), null);
  assert.equal(matchRead("GET", "/api/stock-count-jobs-001/snapshot/2632"), null);
  await http.get(root + "/" + hash).set("X-Test-Automation-Key", "reader").expect(200);
  await http.post(root).set("X-Test-Automation-Key", "reader").expect(401);
  ambiguous = true;
  await lookup().expect(409);
});
