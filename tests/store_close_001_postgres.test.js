"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");
const request = require("supertest");
const { createApp } = require("../apps/admin-api/src/server");
const { loadConfig } = require("../apps/admin-api/src/config");

const testUrl = process.env.STORE_CLOSE_001_FIXTURE_URL;
const queue = "/api/store-close-jobs-001";
const submitKey = "fixture-only-store-close-001-submitter";
const receiverKey = "fixture-only-store-close-001-receiver";
const otherKey = "fixture-only-store-close-004-submitter";
const preview = {
  status: "previewed", processorConfigured: true, openRegisterCount: 0,
  activeDocuments: 2, markedDocuments: 1, unmarkedDocuments: 1, bufferedDocuments: 0,
  registerBillsAwaitingUpload: 0, registerBillsNotReady: 0, registerBillsOpenShift: 0,
};
const completeReceipt = {
  status: "completed", backupSetId: 1254, registerBillsSkipped: 0,
  operations: { salesStock: true, receiptSummary: true, backup: true },
  evidence: { warehouse: true, stockCard: true, saleStatus: true, receiptSummary: true, backup: true },
  counts: { bills: 1, cardRows: 2, warehouseSkus: 2 },
};

test("001 isolates the queue, applies ready bills, and rechecks held bills on the same job", { skip: !testUrl }, async () => {
  const target = new URL(testUrl);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.username, "close001_fixture");
  assert.equal(target.pathname, "/store_close_001_fixture");
  const db = new Pool({ connectionString: testUrl });
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: testUrl,
    STORE_CLOSE_001_SUBMIT_KEY: submitKey, STORE_CLOSE_001_RECEIVER_KEY: receiverKey,
    STORE_CLOSE_004_SUBMIT_KEY: otherKey, STORE_CLOSE_004_RECEIVER_KEY: "fixture-only-store-close-004-receiver",
  });
  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS ingest");
    for (const file of ["099_add_store_close_jobs_005.sql", "100_archive_store_close_005_apply_receipts.sql",
      "101_add_store_close_jobs_004.sql", "103_add_store_close_jobs_001.sql", "103_add_store_close_jobs_001.sql"]) {
      await db.query(readFileSync(join(__dirname, "../migrations", file), "utf8"));
    }
    await db.query("TRUNCATE ingest.store_close_jobs_001, ingest.store_close_jobs_004");
    const { rows: [{ day }] } = await db.query("SELECT (now() AT TIME ZONE 'Asia/Bangkok')::date::text AS day");
    const disabled = request(createApp({ db, config }).app);
    const status = await disabled.get(queue + "/readiness").set("X-Store-Close-Key", receiverKey).expect(200);
    assert.deepEqual(status.body, { branchCode: "001", applyEnabled: false, requireClosedShifts: false });
    const app = request(createApp({ db, config: { ...config, storeClose001ApplyEnabled: true } }).app);
    const collision = request(createApp({ db, config: { ...config, storeClose001SubmitKey: otherKey } }).app);
    await collision.get(queue + "/readiness").set("X-Store-Close-Key", receiverKey).expect(503);
    await app.get(queue + "/readiness").set("X-Store-Close-Key", submitKey).expect(401);
    const ready = await app.get(queue + "/readiness").set("X-Store-Close-Key", receiverKey).expect(200);
    assert.equal(ready.body.applyEnabled, true);

    const create = (key, branchCode) => app.post(queue).set("X-Store-Close-Key", key).send({ branchCode, businessDate: day });
    await create(otherKey, "001").expect(401);
    await create(receiverKey, "001").expect(401);
    await create(submitKey, "004").expect(400);
    await app.post("/api/store-close-jobs-004").set("X-Store-Close-Key", submitKey)
      .send({ branchCode: "004", businessDate: day }).expect(401);

    const { body: job } = await create(submitKey, "001").expect(201);
    assert.equal((await create(submitKey, "001").expect(200)).body.jobId, job.jobId);
    const jobPath = queue + "/" + job.jobId;
    const claim = allowApply => app.post(queue + "/claim").set("X-Store-Close-Key", receiverKey).send({ allowApply });
    const finish = (lease, receipt, overrides) => app.post(jobPath + "/complete").set("X-Store-Close-Key", receiverKey)
      .send({ ...lease, receipt, ...overrides });
    const authorize = () => app.post(jobPath + "/authorize").set("X-Store-Close-Key", submitKey).send({ confirm: true });
    const recheck = () => app.post(jobPath + "/recheck").set("X-Store-Close-Key", submitKey).send({});
    const openPreview = (await claim(false).expect(200)).body;
    await finish(openPreview, preview, { branchCode: "004" }).expect(400);
    const { openRegisterCount, ...missingCount } = preview;
    await finish(openPreview, missingCount).expect(422);
    await finish(openPreview, { ...preview, openRegisterCount: 1, registerBillsAwaitingUpload: 3,
      registerBillsNotReady: 3, registerBillsOpenShift: 2 }).expect(200);
    await authorize().expect(409);
    await recheck().expect(200);
    const heldPreview = (await claim(false).expect(200)).body;
    await finish(heldPreview, { ...preview, openRegisterCount: 1, registerBillsAwaitingUpload: 2,
      registerBillsNotReady: 2, registerBillsOpenShift: 2 }).expect(200);
    const { body: authorized } = await authorize().expect(200);
    assert.equal(authorized.phase, "apply");
    assert.equal(authorized.status, "queued");
    assert.equal(authorized.waitingFor, undefined);
    assert.equal((await create(submitKey, "001").expect(200)).body.jobId, job.jobId);
    await claim(false).expect(204);
    const firstApply = (await claim(true).expect(200)).body;
    await claim(true).expect(204);
    const { registerBillsSkipped, ...missingSkipped } = completeReceipt;
    await finish(firstApply, missingSkipped).expect(422);
    const partial = { ...completeReceipt, registerBillsSkipped: 2 };
    const { body: firstResult } = await finish(firstApply, partial).expect(200);
    assert.equal(firstResult.status, "completed");
    assert.equal(firstResult.completionScope, "ready_bills_only");
    assert.deepEqual(firstResult.result, partial);
    await claim(true).expect(204);
    const { body: followup } = await recheck().expect(200);
    assert.equal(followup.jobId, job.jobId);
    assert.deepEqual(followup.priorApplyReceipts.map(entry => entry.receipt), [partial]);
    await finish((await claim(false).expect(200)).body, { ...preview, registerBillsAwaitingUpload: 2 }).expect(200);
    await authorize().expect(200);
    const finalApply = (await claim(true).expect(200)).body;
    assert.notEqual(finalApply.leaseId, firstApply.leaseId);
    const { body: finalResult } = await finish(finalApply, completeReceipt).expect(200);
    assert.deepEqual(finalResult.result, completeReceipt);
    assert.equal(finalResult.completionScope, undefined);
    assert.deepEqual(finalResult.priorApplyReceipts.map(entry => entry.receipt), [partial]);
    assert.equal((await finish(finalApply, completeReceipt).expect(200)).body.status, "completed");
    await recheck().expect(409);
    await claim(true).expect(204);
  } finally {
    await db.end();
  }
});
