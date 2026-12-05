"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { promisify } = require("node:util");
const { test } = require("node:test");
const { Pool } = require("pg");
const request = require("supertest");
const { createApp } = require("../apps/admin-api/src/server");
const { loadConfig } = require("../apps/admin-api/src/config");

const testUrl = process.env.STORE_CLOSE_004_FIXTURE_URL;
const queue = "/api/store-close-jobs-004";
const submitKey = "fixture-only-store-close-004-submitter";
const receiverKey = "fixture-only-store-close-004-receiver";
const otherKey = "fixture-only-store-close-005-submitter";
const day = "2026-12-08";
const preview = {
  status: "previewed", processorConfigured: false,
  activeDocuments: 2, markedDocuments: 1, unmarkedDocuments: 1, bufferedDocuments: 0,
  registerBillsAwaitingUpload: 2, registerBillsNotReady: 1, registerBillsOpenShift: 1,
};

test("004 queues a separate read-only Preview and returns the PowerShell receipt", { skip: !testUrl }, async () => {
  const target = new URL(testUrl);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.username, "close004_fixture");
  assert.equal(target.pathname, "/store_close_004_fixture");
  const db = new Pool({ connectionString: testUrl });
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: testUrl,
    STORE_CLOSE_004_SUBMIT_KEY: submitKey, STORE_CLOSE_004_RECEIVER_KEY: receiverKey,
    STORE_CLOSE_005_SUBMIT_KEY: otherKey, STORE_CLOSE_005_RECEIVER_KEY: "fixture-only-store-close-005-receiver",
    STORE_CLOSE_005_ENABLE_APPLY: "true",
  });
  const app = createApp({ db, config }).app;
  let server;
  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS ingest");
    for (const file of ["099_add_store_close_jobs_005.sql", "100_archive_store_close_005_apply_receipts.sql",
      "101_add_store_close_jobs_004.sql", "101_add_store_close_jobs_004.sql"]) {
      await db.query(readFileSync(join(__dirname, "../migrations", file), "utf8"));
    }
    await db.query("TRUNCATE ingest.store_close_jobs_004, ingest.store_close_jobs_005");
    server = await new Promise(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    const url = "http://127.0.0.1:" + server.address().port;
    const http = request(url);
    const submit = (key, branchCode = "004") =>
      http.post(queue).set("X-Store-Close-Key", key).send({ branchCode, businessDate: day });

    await submit(otherKey).expect(401);
    await submit(receiverKey).expect(401);
    await submit(submitKey, "005").expect(400);
    await http.post("/api/store-close-jobs").set("X-Store-Close-Key", submitKey)
      .send({ branchCode: "005", businessDate: day }).expect(401);
    const collisions = request(createApp({ db, config: { ...config, storeClose004SubmitKey: otherKey } }).app);
    await collisions.post(queue).set("X-Store-Close-Key", otherKey)
      .send({ branchCode: "004", businessDate: day }).expect(503);

    const other = await http.post("/api/store-close-jobs").set("X-Store-Close-Key", otherKey)
      .send({ branchCode: "005", businessDate: day }).expect(201);
    const { body: job } = await submit(submitKey).expect(201);
    assert.notEqual(job.jobId, other.body.jobId);
    assert.equal((await submit(submitKey).expect(200)).body.jobId, job.jobId);
    await http.get(queue + "/" + other.body.jobId).set("X-Store-Close-Key", submitKey).expect(404);
    await http.post(queue + "/claim").set("X-Store-Close-Key", submitKey).send({}).expect(401);
    await http.post(queue + "/claim").set("X-Store-Close-Key", receiverKey).send({}).expect(200);
    await db.query("UPDATE ingest.store_close_jobs_004 SET lease_until=now()-interval '1 minute'");
    const held = (await http.post(queue + "/claim").set("X-Store-Close-Key", receiverKey)
      .send({ allowApply: true }).expect(200)).body;
    assert.equal(held.jobId, job.jobId);
    assert.equal(held.phase, "preview");
    const finish = body => http.post(queue + "/" + job.jobId + "/complete").set("X-Store-Close-Key", receiverKey)
      .send({ ...held, receipt: preview, ...body });
    await finish({ branchCode: "005" }).expect(400);
    await finish({ leaseId: randomUUID() }).expect(409);
    await finish({ receipt: { ...preview, processorConfigured: true } }).expect(422);
    await finish({ phase: "apply", receipt: { status: "completed" } }).expect(422);
    await db.query("UPDATE ingest.store_close_jobs_004 SET lease_until=now()-interval '1 minute'");

    const { stdout } = await promisify(execFile)("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-File", join(__dirname, "helpers", "store-close-004-preview-fixture.ps1"),
    ], { timeout: 20000, env: { ...process.env, SC004_TEST_API: url + queue, SC004_TEST_RECEIVER_KEY: receiverKey } });
    const returned = JSON.parse(stdout.trim());
    assert.equal(returned.status, "previewed");
    assert.equal(returned.jobId, job.jobId);
    assert.deepEqual(returned.preview, preview);
    await http.post(queue + "/" + job.jobId + "/authorize").set("X-Store-Close-Key", submitKey)
      .send({ confirm: true }).expect(409);
    const today = (await db.query("SELECT ((now() AT TIME ZONE 'Asia/Bangkok')::date)::text AS day")).rows[0].day;
    const liveApp = request(createApp({ db, config: { ...config, storeClose004ApplyEnabled: true } }).app);
    const close = (await liveApp.post(queue).set("X-Store-Close-Key", submitKey)
      .send({ branchCode: "004", businessDate: today }).expect(201)).body;
    const closePath = queue + "/" + close.jobId;
    const authorize = () => liveApp.post(closePath + "/authorize").set("X-Store-Close-Key", submitKey)
      .send({ confirm: true });
    const claim = allowApply => liveApp.post(queue + "/claim").set("X-Store-Close-Key", receiverKey)
      .send({ allowApply });
    const complete = (lease, receipt) => liveApp.post(closePath + "/complete").set("X-Store-Close-Key", receiverKey)
      .send({ ...lease, receipt });
    await authorize().expect(409);
    const closePreview = (await claim(false).expect(200)).body;
    assert.equal(closePreview.phase, "preview");
    const ready = [
      { documentNumber: "S2612004001-1", documentType: "1", reason: "eligible" },
      { documentNumber: "R2612004001-2", documentType: "9", reason: "eligible" },
    ];
    const waiting = [{ documentNumber: "S2612004002-3", documentType: "1", reason: "shift_open" }];
    const review = [{ documentNumber: "S2612004002-4", documentType: "1", reason: "separate_tax_document" }];
    const billScope = { ready, waiting, review };
    const shaped = { ...preview, processorConfigured: true, billScope };
    await complete(closePreview, { ...shaped, billScope: { ...billScope, waiting: ready } }).expect(422);
    assert.deepEqual((await complete(closePreview, shaped).expect(200)).body.preview.billScope, billScope);
    await authorize().expect(409);
    await liveApp.post(closePath + "/recheck").set("X-Store-Close-Key", submitKey).send({}).expect(200);
    const fresh = (await claim(false).expect(200)).body;
    await complete(fresh, { ...shaped, billScope: { ready, waiting, review: [] } }).expect(200);
    await authorize().expect(200);
    await claim(false).expect(204);
    const running = (await claim(true).expect(200)).body;
    assert.equal(running.phase, "apply");
    await claim(true).expect(204);
    const receipt = {
      status: "completed", backupSetId: 1253, registerBillsSkipped: 1,
      operations: { salesStock: true, receiptSummary: true, backup: true },
      evidence: { warehouse: true, stockCard: true, saleStatus: true, receiptSummary: true, backup: true },
      counts: { bills: 2, cardRows: 3, warehouseSkus: 2 },
      postedDocuments: [
        { documentNumber: ready[0].documentNumber, documentType: "1", total: "100.00", cardRows: 1 },
        { documentNumber: ready[1].documentNumber, documentType: "9", total: "-25.00", cardRows: 2 },
      ],
    };
    await complete(running, { ...receipt, backupSetId: 0 }).expect(422);
    await complete(running, { ...receipt, postedDocuments: receipt.postedDocuments.slice(0, 1) }).expect(422);
    assert.equal((await complete(running, receipt).expect(200)).body.status, "completed");
    assert.deepEqual((await complete(running, receipt).expect(200)).body.result, receipt);
    await claim(true).expect(204);
    const oldJob = (await http.get("/api/store-close-jobs/" + other.body.jobId)
      .set("X-Store-Close-Key", otherKey).expect(200)).body;
    assert.equal(oldJob.status, "queued");
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.end();
  }
});
