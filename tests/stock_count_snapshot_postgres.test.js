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
    const fs = require("node:fs");
    const xlsx = require("xlsx");
    const { createHash, randomUUID } = require("node:crypto");
    const { xlsxType } = require("../apps/admin-api/src/routes/stock-count-jobs");
    const queue = "/api/stock-count-jobs-004";
    const upload004 = "/api/sync/stock-count-snapshots-004";
    const routes004 = "../migrations/";
    for (const file of ["098_add_stock_count_jobs_005.sql", "102_add_stock_count_jobs_004.sql"]) {
      await db.query(fs.readFileSync(join(__dirname, routes004, file), "utf8"));
    }
    await db.query("INSERT INTO ingest.sync_runs VALUES " +
      "(2573,'004','adapos_sync','success','applied',now()-interval '20 seconds','adapos_branch_004')");
    const transferKey = "fixture-only-stock-count-upload-004-001";
    const submitKey = "fixture-only-stock-count-submit-004-001";
    const receiverKey = "fixture-only-stock-count-receiver-004-001";
    const c004 = loadConfig({
      NODE_ENV: "test", DATABASE_URL: testUrl, AUTH_JWT_SECRET: "test-stockcount-004-session",
      STOCK_COUNT_004_RETAIL_UPLOAD_KEY: transferKey, STOCK_COUNT_004_JOB_SUBMIT_KEY: submitKey,
      STOCK_COUNT_004_JOB_RECEIVER_KEY: receiverKey,
    });
    const client = supertest(createApp({ config: c004, db }).app);
    const post = resource => client.post(queue + resource).set("X-Stock-Count-Job-Key", submitKey);
    const receive = resource => client.post(queue + resource).set("X-Stock-Count-Job-Key", receiverKey);
    await client.post(upload004).set("X-Stock-Count-Upload-Key", transferKey)
      .send({ ...payload, syncRunId: "2573" }).expect(400);
    await client.post(upload004).set("X-Stock-Count-Upload-Key", transferKey)
      .send({ ...payload, syncRunId: "2573", branchCode: "004", machine: "SERVER004" }).expect(201);

    const prepared = (await post("/prepare").send({ requestId: randomUUID(), reuseSyncRunId: "2573" }).expect(201)).body;
    const prepareClaim = (await receive("/claim").send({ allowApply: false }).expect(200)).body;
    const prepareReceipt = { jobId: prepared.jobId, status: "snapshot_ready", syncRunId: "2573" };
    await receive("/" + prepared.jobId + "/complete").send({ ...prepareClaim, receipt: prepareReceipt }).expect(200);
    const snapshot = (await client.get(queue + "/snapshot/2573").set("X-Stock-Count-Job-Key", submitKey).expect(200)).body;
    assert.equal(snapshot.branch_code, "004");
    const workbookResponse = await client.get(queue + "/snapshot/2573?format=xlsx&category=normal")
      .set("X-Stock-Count-Job-Key", submitKey).buffer(true).parse((res, done) => {
        const chunks = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      }).expect(200);
    const workbook004 = xlsx.read(workbookResponse.body);
    assert.deepEqual(workbook004.SheetNames, ["ปกติ"]);
    const ws = workbook004.Sheets["ปกติ"];
    assert.equal(ws.D3.v, "000002");
    assert.equal(ws.F3.v, 10);
    assert.equal(ws.H3?.v ?? "", "");
    ws.A1.v += " | [TEST]";
    ws.H3 = { t: "n", v: 9 };
    const output = () => xlsx.write(workbook004, { type: "buffer", bookType: "xlsx" });
    await post("/?runId=2573&pilot=1").set("Content-Type", xlsxType).send(output()).expect(422);
    ws.H3.v = 10;
    const file = output();
    const sha = createHash("sha256").update(file).digest("hex");
    const pilot = (await post("/?runId=2573&pilot=1").set("Content-Type", xlsxType).send(file).expect(201)).body;
    const id = "/" + pilot.jobId;
    await post(id + "/authorize-save").send({ confirmUnapproved: true, sourceSha256: sha }).expect(409);
    const candidate = (await receive("/claim").send({ allowApply: false }).expect(200)).body;
    assert.equal(candidate.job.jobId, pilot.jobId);
    assert.equal(candidate.job.files[0].records[0].quantity, "10");
    const receipt = {
      jobId: pilot.jobId, branch: "004", warehouse: "001", event: "2026-12", heldRows: [],
      mode: "Preview", status: "previewed", documents: [],
      groups: [{ category: "normal", rows: 1, explicitZeroRows: 0, sourceSha256: sha, countDigest: "a".repeat(64) }],
    };
    await receive(id + "/complete").send({ ...candidate, receipt }).expect(200);
    await receive(id + "/complete").send({ ...candidate, receipt }).expect(200);
    await post(id + "/authorize-save").send({ confirmUnapproved: true, sourceSha256: sha }).expect(200);
    await receive("/claim").send({ allowApply: false }).expect(204);
    const apply = (await receive("/claim").send({ allowApply: true }).expect(200)).body;
    const doc = { category: "normal", result: "SAVED", rows: 1, branch: "004", warehouse: "001", documentNumber: "IU00426-000001" };
    const savedReceipt = { ...receipt, mode: "Apply", status: "saved", documents: [{ ...doc, approved: 1 }] };
    await receive(id + "/complete").send({ ...apply, receipt: savedReceipt }).expect(422);
    savedReceipt.documents[0].approved = 0;
    const completed = (await receive(id + "/complete").send({ ...apply, receipt: savedReceipt }).expect(200)).body;
    assert.equal(completed.status, "saved");
    assert.equal(completed.result.documents[0].approved, 0);

  } finally {
    await db.end();
  }
});
