"use strict";

const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { promisify } = require("node:util");
const { test } = require("node:test");
const { Pool } = require("pg");
const request = require("supertest");
const { createApp } = require("../apps/admin-api/src/server");
const { loadConfig } = require("../apps/admin-api/src/config");

const testUrl = process.env.STORE_CLOSE_005_FIXTURE_URL;
const queue = "/api/store-close-jobs";
const submitKey = "fixture-store-close-submit-only-key-for-005";
const receiverKey = "fixture-store-close-receiver-only-key-for-005";
const stockKey = "fixture-stock-count-submit-only-key-unchanged";

async function receiver(url, { allowApply = false, outcome = "", adaDirectory = "" } = {}) {
  const adapterSql = join(__dirname, "../apps/store-close-relay/Close-Store005-ObservedSales.sql");
  const { stdout } = await promisify(execFile)(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      join(__dirname, "helpers", "store-close-005-fixture.ps1")],
    {
      windowsHide: true, timeout: adaDirectory ? 180000 : 20000,
      env: { ...process.env, STORE_CLOSE_FIXTURE_HTTP: url + queue, STORE_CLOSE_FIXTURE_KEY: receiverKey,
        STORE_CLOSE_FIXTURE_APPLY: allowApply ? "1" : "0", STORE_CLOSE_FIXTURE_OUTCOME: outcome,
        STORE_CLOSE_FIXTURE_ADA_DIR: adaDirectory,
        STORE_CLOSE_FIXTURE_SQL_SHA256: createHash("sha256").update(readFileSync(adapterSql)).digest("hex") },
    },
  );
  return JSON.parse(stdout.trim());
}

test("005 close queue and PowerShell Receiver on an isolated database", { skip: !testUrl }, async t => {
  const target = new URL(testUrl);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.username, "close005_fixture");
  assert.equal(target.pathname, "/store_close_005_fixture");
  const db = new Pool({ connectionString: testUrl });
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: testUrl, STORE_CLOSE_005_SUBMIT_KEY: submitKey,
    STORE_CLOSE_005_RECEIVER_KEY: receiverKey, STOCK_COUNT_005_JOB_SUBMIT_KEY: stockKey,
    STOCK_COUNT_005_JOB_RECEIVER_KEY: "separate-excel-receiver-key-for-fixture",
    STOCK_COUNT_005_REVIEWED_WORKBOOK_SHA256: "a".repeat(64),
  });
  const appFor = storeClose005ApplyEnabled => createApp({
    db, config: { ...config, storeClose005ApplyEnabled },
  }).app;

  const migration = readFileSync(join(__dirname, "../migrations/099_add_store_close_jobs_005.sql"), "utf8");
  const historyMigration = readFileSync(join(__dirname, "../migrations/100_archive_store_close_005_apply_receipts.sql"), "utf8");
  let listener;
  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS ingest");
    await db.query(migration);
    await db.query(migration);
    await db.query(historyMigration);
    await db.query(historyMigration);
    await db.query("TRUNCATE ingest.store_close_jobs_005");
    listener = await new Promise(resolve => {
      const server = appFor(true).listen(0, "127.0.0.1", () => resolve(server));
    });
    const url = "http://127.0.0.1:" + listener.address().port;
    const http = request(url);
    const date = (await db.query("SELECT ((now() AT TIME ZONE 'Asia/Bangkok')::date)::text AS day")).rows[0].day;
    const requested = { branchCode: "005", businessDate: date };
    const submit = body => http.post(queue).set("X-Store-Close-Key", submitKey).send(body);
    const get = id => http.get(queue + "/" + id).set("X-Store-Close-Key", submitKey);
    const authorize = id => http.post(queue + "/" + id + "/authorize")
      .set("X-Store-Close-Key", submitKey).send({ confirm: true });
    const recheck = id => http.post(queue + "/" + id + "/recheck").set("X-Store-Close-Key", submitKey);
    const claim = allowApply => http.post(queue + "/claim")
      .set("X-Store-Close-Key", receiverKey).send({ allowApply });
    const finish = (job, receipt, leaseId = job.leaseId) => http.post(queue + "/" + job.jobId + "/complete")
      .set("X-Store-Close-Key", receiverKey)
      .send({ businessDate: date, branchCode: "005", phase: job.phase, leaseId, receipt });
    let id;

    await t.test("cross-queue keys, unexpected payloads and duplicate submission", async () => {
      await http.post(queue).send(requested).expect(401);
      await http.post(queue).set("X-Store-Close-Key", receiverKey).send(requested).expect(401);
      await http.post(queue + "/claim").set("X-Store-Close-Key", submitKey).send({}).expect(401);
      await http.post("/api/stock-count-jobs").set("X-Stock-Count-Job-Key", stockKey).send(requested).expect(415);
      await submit({ ...requested, branchCode: "004" }).expect(400);
      await submit({ ...requested, businessDate: "2026-02-30" }).expect(400);
      await submit({ ...requested, command: "fixture-only" }).expect(400);
      const replies = await Promise.all([submit(requested), submit(requested)]);
      assert.deepEqual(replies.map(r => r.status).sort(), [200, 201]);
      id = replies[0].body.jobId;
      assert.equal(replies[1].body.jobId, id);
      await authorize(id).expect(409);
    });

    await t.test("read-only Preview through PowerShell and explicit enablement", async () => {
      const blocked = await receiver(url, { outcome: "register_busy" });
      assert.equal(blocked.preview.registerBillsNotReady, 5);
      await authorize(id).expect(409);
      await http.post(queue + "/" + id + "/recheck").set("X-Store-Close-Key", submitKey).expect(200);
      const preview = await receiver(url);
      assert.equal(preview.jobId, id);
      assert.equal(preview.status, "previewed");
      assert.equal(preview.preview.unmarkedDocuments, 1);
      assert.equal(preview.result, null);
      await http.post(queue + "/" + id + "/recheck").set("X-Store-Close-Key", submitKey).expect(200);
      assert.equal((await receiver(url)).status, "previewed");
      await request(appFor(false)).post(queue + "/" + id + "/authorize")
        .set("X-Store-Close-Key", submitKey).send({ confirm: true }).expect(409);
      const previewOnly = request(createApp({
        db, config: { ...config, storeClose005SubmitKey: "", storeClose005ReceiverKey: "", storeClose005ApplyEnabled: true },
      }).app);
      const fallback = await previewOnly.post(queue).set("X-Store-Close-Key", stockKey).send(requested).expect(200);
      assert.equal(fallback.body.jobId, id);
      await previewOnly.post(queue + "/" + id + "/authorize")
        .set("X-Store-Close-Key", stockKey).send({ confirm: true }).expect(409);
      assert.equal((await authorize(id).expect(200)).body.phase, "apply");
      assert.equal((await authorize(id).expect(200)).body.jobId, id);
      assert.equal((await receiver(url)).status, "idle");
    });

    await t.test("receipt proof and lease expiry cannot trigger another write", async () => {
      const held = (await claim(true).expect(200)).body;
      assert.equal(held.jobId, id);
      await claim(true).expect(204);
      await finish(held, { status: "completed", backupSetId: 123 }).expect(422);
      await db.query("UPDATE ingest.store_close_jobs_005 SET lease_until=now()-interval '1 minute' WHERE job_id=$1", [id]);
      assert.equal((await get(id).expect(200)).body.status, "needs_review");
      await claim(true).expect(204);
      const receipt = { status: "needs_review", reason: "processor_outcome_unknown" };
      await finish(held, receipt, randomUUID()).expect(409);
      await finish(held, receipt).expect(200);
      await finish(held, receipt).expect(200);
      assert.equal((await submit(requested).expect(200)).body.status, "needs_review");
      await http.post(queue + "/" + id + "/recheck").set("X-Store-Close-Key", submitKey).expect(409);
      await claim(true).expect(204);
    });

    await t.test("full PowerShell receipt and replay after completion", async () => {
      await db.query("DELETE FROM ingest.store_close_jobs_005 WHERE job_id=$1", [id]);
      id = (await submit(requested).expect(201)).body.jobId;
      assert.equal((await receiver(url)).status, "previewed");
      await authorize(id).expect(200);
      const completed = await receiver(url, { allowApply: true });
      assert.equal(completed.jobId, id);
      assert.equal(completed.status, "completed");
      assert.equal(completed.result.backupSetId, 123);
      assert.equal((await receiver(url, { allowApply: true })).status, "idle");
      assert.equal((await submit(requested).expect(200)).body.jobId, id);
    });

    await t.test("processor exception becomes a terminal review, not a retry", async () => {
      await db.query("DELETE FROM ingest.store_close_jobs_005 WHERE job_id=$1", [id]);
      id = (await submit(requested).expect(201)).body.jobId;
      assert.equal((await receiver(url)).status, "previewed");
      await authorize(id).expect(200);
      const stopped = await receiver(url, { allowApply: true, outcome: "failed" });
      assert.equal(stopped.result.reason, "processor_outcome_unknown");
      assert.equal(stopped.status, "needs_review");
      assert.equal((await receiver(url, { allowApply: true })).status, "idle");
    });

    await t.test("skips open shifts, reports backup-only, and retains the receipt when rechecking", async () => {
      await db.query("DELETE FROM ingest.store_close_jobs_005 WHERE job_id=$1", [id]);
      id = (await submit(requested).expect(201)).body.jobId;
      const unknown = await receiver(url, { outcome: "unknown_shift" });
      assert.equal(unknown.preview.registerBillsOpenShift, 4);
      await authorize(id).expect(409);
      await recheck(id).expect(200);
      const openOnly = await receiver(url, { outcome: "open_only" });
      assert.equal(openOnly.preview.registerBillsOpenShift, 5);
      await authorize(id).expect(200);
      const completed = await receiver(url, { allowApply: true, outcome: "open_only" });
      assert.equal(completed.status, "completed");
      assert.equal(completed.result.registerBillsSkipped, 5);
      assert.deepEqual(completed.result.operations,
        { salesStock: "no_eligible_bills", receiptSummary: "no_eligible_bills", backup: true });
      const queued = (await recheck(id).expect(200)).body;
      assert.deepEqual(queued.priorApplyReceipts.map(item => item.receipt), [completed.result]);
      const mixed = await receiver(url, { outcome: "mixed" });
      assert.equal(mixed.preview.unmarkedDocuments, 1);
      assert.equal(mixed.preview.registerBillsOpenShift, 5);
      await authorize(id).expect(200);
    });

    const adaDirectory = process.env.STORE_CLOSE_005_ADA_COPY_DIRECTORY;
    await t.test("real Ada procedures and verified backup on the restored 005 copy", { skip: !adaDirectory }, async () => {
      assert.equal(date, "2026-12-04", "the observed receipt fixture is pinned to 4 December");
      await db.query("DELETE FROM ingest.store_close_jobs_005 WHERE job_id=$1", [id]);
      id = (await submit(requested).expect(201)).body.jobId;
      assert.equal((await receiver(url, { outcome: "mixed" })).status, "previewed");
      await authorize(id).expect(200);
      const result = await receiver(url, { allowApply: true, adaDirectory });
      assert.equal(result.status, "completed", JSON.stringify(result));
      assert.equal(result.jobId, id);
      assert.deepEqual(result.result.counts, { bills: 31, cardRows: 70, warehouseSkus: 66 });
      assert.equal(result.result.registerBillsSkipped, 3);
      assert.ok(result.result.backupSetId > 0);
      assert.equal((await receiver(url, { allowApply: true, adaDirectory })).status, "idle");
    });
  } finally {
    if (listener) await new Promise(resolve => listener.close(resolve));
    await db.end();
  }
});
