"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");
const request = require("supertest");
const XLSX = require("xlsx");
const { createApp } = require("../apps/admin-api/src/server");
const { loadConfig } = require("../apps/admin-api/src/config");

const fixtureUrl = process.env.STOCK_COUNT_003_FIXTURE_URL;
const closePath = "/api/store-close-jobs-003";
const countPath = "/api/stock-count-jobs-003";
const fileType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

test("003 isolates both queues and saves H only after post-close Morning, with the issued snapshot", { skip: !fixtureUrl }, async () => {
  const target = new URL(fixtureUrl);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.username, "stock003_fixture");
  assert.equal(target.pathname, "/stock_count_003_fixture");
  const db = new Pool({ connectionString: fixtureUrl });
  const closeSubmit = "test-only-003-store-close-submit";
  const closeReceiver = "test-only-003-store-close-receiver";
  const countSubmit = "test-only-003-stock-count-submit";
  const countReceiver = "test-only-003-stock-count-receiver";
  const uploadKey = "test-only-003-stock-count-upload-key";
  const submit005 = "test-only-005-stock-count-submit";
  const receiver005 = "test-only-005-stock-count-receiver";
  const upload005 = "test-only-005-stock-count-upload-key";
  const otherBranch = "test-only-004-store-close-submit";
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: fixtureUrl,
    STORE_CLOSE_003_SUBMIT_KEY: closeSubmit, STORE_CLOSE_003_RECEIVER_KEY: closeReceiver,
    STORE_CLOSE_003_ENABLE_APPLY: "true", STORE_CLOSE_004_SUBMIT_KEY: otherBranch,
    STOCK_COUNT_003_JOB_SUBMIT_KEY: countSubmit, STOCK_COUNT_003_JOB_RECEIVER_KEY: countReceiver,
    STOCK_COUNT_003_RETAIL_UPLOAD_KEY: uploadKey, STOCK_COUNT_003_ENABLE_APPLY: "true",
    STOCK_COUNT_005_JOB_SUBMIT_KEY: submit005, STOCK_COUNT_005_JOB_RECEIVER_KEY: receiver005,
    STOCK_COUNT_005_RETAIL_UPLOAD_KEY: upload005,
  });

  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS ingest");
    await db.query("CREATE TABLE IF NOT EXISTS ingest.sync_runs (sync_run_id bigint PRIMARY KEY, branch_code text, " +
      "source_name text, sync_type text, status text, apply_status text, started_at timestamptz, finished_at timestamptz)");
    for (const migration of ["097_add_stock_count_snapshots.sql", "098_add_stock_count_jobs_005.sql",
      "099_add_store_close_jobs_005.sql", "100_archive_store_close_005_apply_receipts.sql",
      "105_add_stock_count_and_store_close_jobs_003.sql", "106_add_stock_count_issued_workbooks.sql",
      "107_add_stock_count_catalogue_reference.sql", "107_add_stock_count_catalogue_reference.sql"]) {
      await db.query(readFileSync(join(__dirname, "../migrations", migration), "utf8"));
    }
    await db.query("TRUNCATE ingest.stock_count_jobs_003, ingest.stock_count_jobs_005, ingest.store_close_jobs_003, ingest.store_close_jobs_005, ingest.stock_count_catalog_003, ingest.stock_count_catalog_confirmed, ingest.stock_count_issued_workbooks, ingest.stock_count_subtype_reference, ingest.stock_count_snapshots, ingest.sync_runs");
    const { rows: [{ day }] } = await db.query("SELECT (now() AT TIME ZONE 'Asia/Bangkok')::date::text AS day");
    const app = request(createApp({ db, config }).app);
    const close = (route, key = closeSubmit) => app.post(closePath + route).set("X-Store-Close-Key", key);
    const count = (route, key = countSubmit) => app.post(countPath + route).set("X-Stock-Count-Job-Key", key);
    const applyDay = { branchCode: "003", businessDate: day };
    await close("", otherBranch).send(applyDay).expect(401);
    await close("", closeReceiver).send(applyDay).expect(401);
    const { body: storeClose } = await close("").send(applyDay).expect(201);
    const { body: closePreview } = await close("/claim", closeReceiver).send({}).expect(200);
    await close("/" + storeClose.jobId + "/complete", closeReceiver).send({
      ...closePreview, receipt: { status: "previewed", processorConfigured: true, openRegisterCount: 0, activeDocuments: 1,
        markedDocuments: 0, unmarkedDocuments: 1, bufferedDocuments: 0, registerBillsAwaitingUpload: 0,
        registerBillsNotReady: 0, registerBillsOpenShift: 0 },
    }).expect(200);
    await close("/" + storeClose.jobId + "/authorize").send({ confirm: true, requireBackupCapacity: true }).expect(409);
    const goodCapacity = { folder: "C:\\ProgramData\\SCStockCount003\\Backups", databaseBytes: 5000,
      requiredBytes: 6000, freeBytes: 7000, ready: true, checkedAt: new Date().toISOString() };
    const recheckCapacity = async capacity => {
      await close("/" + storeClose.jobId + "/recheck").send({}).expect(200);
      const { body: claim } = await close("/claim", closeReceiver).send({}).expect(200);
      await close("/" + storeClose.jobId + "/complete", closeReceiver).send({
        ...claim, receipt: { status: "previewed", processorConfigured: true, openRegisterCount: 0, activeDocuments: 1,
          markedDocuments: 0, unmarkedDocuments: 1, bufferedDocuments: 0, registerBillsAwaitingUpload: 0,
          registerBillsNotReady: 0, registerBillsOpenShift: 0, backupCapacity: capacity },
      }).expect(200);
    };
    await recheckCapacity({ ...goodCapacity, freeBytes: 4000, ready: false });
    await close("/" + storeClose.jobId + "/authorize").send({ confirm: true }).expect(409);
    await recheckCapacity(goodCapacity);
    await close("/" + storeClose.jobId + "/authorize").send({ confirm: true, requireBackupCapacity: true }).expect(200);
    const { body: closeApply } = await close("/claim", closeReceiver).send({ allowApply: true }).expect(200);
    await close("/" + storeClose.jobId + "/complete", closeReceiver).send({
      ...closeApply, receipt: { status: "completed", backupSetId: 73, registerBillsSkipped: 0,
        operations: { salesStock: true, receiptSummary: true, backup: true },
        evidence: { warehouse: true, stockCard: true, saleStatus: true, receiptSummary: true, backup: true },
        counts: { bills: 1, cardRows: 1, warehouseSkus: 1 } },
    }).expect(200);
    await db.query("UPDATE ingest.store_close_jobs_003 SET updated_at=now()-interval '6 minutes'");

    const upload = async (id, qty, minutesAgo) => {
      const capturedAt = new Date(Date.now() - (minutesAgo - 1) * 60_000).toISOString();
      await db.query("INSERT INTO ingest.sync_runs VALUES($1,'003','adapos_sync','adapos_branch_003','success','applied'," +
        "now()-($2::int * interval '1 minute'),now()-($2::int * interval '1 minute'))", [id, minutesAgo]);
      const rows = [{ stockCode: "IC-000001", productCode: "IC-000001", barcode: "8850123456789",
        name: "ปกติ Test item", unit: "box", category: "สามัญ", subtype: "Test class", quantity: qty, unknownMovementCount: 0 }];
      await app.post("/api/sync/stock-count-snapshots-003").set("X-Stock-Count-Upload-Key", uploadKey).send({
        syncRunId: id, source: "ada_stock_card", machine: "POSSRV", instance: "SQLEXPRESS", database: "AdaAcc",
        branchCode: "003", warehouseCode: "001", countMonth: "2026-12", capturedAt, sourceRowCount: rows.length, rows,
      }).expect(201);
    };

    await upload("1001", "10", 90);
    const snapshot = () => app.get(countPath + "/snapshot/1001").set("X-Stock-Count-Job-Key", countSubmit);
    assert.deepEqual((await snapshot().expect(200)).body.rows[0].reviewReasons, ["category"]);
    const correction = { productCode: "IC-000001", barcode: "8850123456789", category: "ปกติ", subtype: "Confirmed type" };
    await db.query("INSERT INTO ingest.stock_count_subtype_reference(branch_code,source_sha256,source_label,product_code,barcode,unit,category,subtype) VALUES ('005',$1,'approved fixture','IC-000001','8850123456789','box','ปกติ','Confirmed type')", ["a".repeat(64)]);
    const reference = await app.get(countPath + "/snapshot/1001/catalogue-reference").set("X-Stock-Count-Job-Key", countSubmit).expect(200);
    assert.equal(reference.body.matched[0].subtype, "Confirmed type");
    assert.equal(reference.body.matched[0].sources[0].branch, "005");
    const preflight = async (runId, fail = false) => {
      const { body: queued } = await count("/snapshot/" + runId + "/catalogue-preflight").send({ requestId: randomUUID() }).expect(201);
      assert.equal(queued.kind, "catalogue");
      const { body: claim } = await count("/claim", countReceiver).send({ allowApply: true }).expect(200);
      assert.equal(claim.phase, "preview");
      assert.equal(claim.job.kind, "count");
      assert.equal(claim.job.purpose, "catalogue-preflight");
      assert.equal(claim.job.files[0].records[0].quantity, "0");
      const groups = claim.job.files.map(f => ({ category: f.category, rows: f.records.length, explicitZeroRows: f.records.length,
        sourceSha256: queued.sourceSha256, countDigest: "a".repeat(64) }));
      await count("/" + queued.jobId + "/complete", countReceiver).send({ ...claim,
        receipt: { jobId: queued.jobId, branch: "003", warehouse: "001", event: "2026-12", mode: "Preview",
          groups, heldRows: [], documents: [], status: fail ? "needs_review" : "previewed" } }).expect(200);
      await count("/" + queued.jobId + "/authorize-save").send({ confirmUnapproved: true, sourceSha256: queued.sourceSha256 }).expect(409);
      return queued.jobId;
    };
    const failedPreflight = await preflight("1001", true);
    await count("/snapshot/1001/confirm-catalog").send({ confirmed: true, corrections: [correction], preflightJobId: failedPreflight }).expect(409);
    const goodPreflight = await preflight("1001");
    const confirmCatalog = changes => count("/snapshot/1001/confirm-catalog").send({ confirmed: true, corrections: changes, preflightJobId: goodPreflight });
    await confirmCatalog([{ ...correction, barcode: "wrong" }]).expect(422);
    await confirmCatalog([correction]).expect(201);
    await confirmCatalog([correction]).expect(200);
    await confirmCatalog([{ ...correction, category: "เภสัช" }]).expect(409);
    assert.equal((await snapshot().expect(200)).body.summary.reviewCount, 0);
    const { body: issued } = await app.get(countPath + "/snapshot/1001?format=xlsx&category=normal")
      .set("X-Stock-Count-Job-Key", countSubmit).buffer(true).parse((res, done) => {
        const chunks = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
        res.on("error", done);
      }).expect(200);
    const workbook = XLSX.read(issued, { type: "buffer" });
    const sheet = workbook.Sheets["ปกติ"];
    assert.match(sheet.A1.v, /ยอดระบบ ณ/u);
    assert.doesNotMatch(sheet.A1.v, /1001/);
    assert.equal(sheet.F3.v, 10);
    assert.equal(sheet.G3.v, "Confirmed type");
    XLSX.utils.sheet_add_aoa(sheet, [[8]], { origin: "H3" });
    const reviewed = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    await count("?runId=1001", countReceiver).set("Content-Type", fileType).send(reviewed).expect(401);
    const { body: job } = await count("?runId=1001").set("Content-Type", fileType).send(reviewed).expect(201);
    const { body: preview } = await count("/claim", countReceiver).send({ allowApply: false }).expect(200);
    assert.equal(preview.job.syncRunId, "1001");
    assert.equal(preview.job.files[0].records[0].quantity, "8");
    const group = { category: "normal", rows: 1, explicitZeroRows: 0, sourceSha256: job.sourceSha256, countDigest: "a".repeat(64) };
    const receiptBase = { jobId: job.jobId, branch: "003", warehouse: "001", event: "2026-12", heldRows: [], groups: [group] };
    await count("/" + job.jobId + "/complete", countReceiver).send({
      ...preview, receipt: { ...receiptBase, mode: "Preview", status: "previewed", documents: [] },
    }).expect(200);
    const authorize = () => count("/" + job.jobId + "/authorize-save").send({ confirmUnapproved: true, sourceSha256: job.sourceSha256 });
    await authorize().expect(409);

    const { body: morning } = await count("/prepare").send({ requestId: randomUUID() }).expect(201);
    const { body: prep } = await count("/claim", countReceiver).send({ allowApply: false }).expect(200);
    await upload("2001", "7", 3);
    await count("/" + morning.jobId + "/complete", countReceiver).send({
      ...prep, receipt: { jobId: morning.jobId, status: "snapshot_ready", syncRunId: "2001" },
    }).expect(200);
    await count("?runId=2001").set("Content-Type", fileType).send(reviewed).expect(422);
    await authorize().expect(200);
    const { body: save } = await count("/claim", countReceiver).send({ allowApply: true }).expect(200);
    assert.equal(save.job.syncRunId, "1001");
    const documents = [{ category: "normal", result: "SAVED", branch: "003", warehouse: "001", documentNumber: "IU00326-999901", rows: 1, approved: 0 }];
    const saved = await count("/" + job.jobId + "/complete", countReceiver).send({
      ...save, receipt: { ...receiptBase, mode: "Apply", status: "saved", documents },
    }).expect(200);
    assert.equal(saved.body.result.documents[0].approved, 0);
    assert.equal((await authorize().expect(200)).body.result.documents[0].documentNumber, "IU00326-999901");

    // The marked pilot uses today's Morning even when Store Close is not complete.
    await db.query("UPDATE ingest.store_close_jobs_003 SET status='previewed'");
    await upload("2002", "7", 1);
    const pilotPreflight = await preflight("2002");
    await app.post(countPath + "/snapshot/2002/confirm-catalog").set("X-Stock-Count-Job-Key", countSubmit)
      .send({ confirmed: true, preflightJobId: pilotPreflight, corrections: [{ productCode: "IC-000001", barcode: "8850123456789", category: "ปกติ", subtype: "Test class" }] }).expect(201);

    const testPilot = async (branch, submit, receiver, runId) => {
      const path = "/api/stock-count-jobs-" + branch;
      const send = (route, key = submit) => app.post(path + route).set("X-Stock-Count-Job-Key", key);
      const native = await app.get(path + "/snapshot/" + runId + "?format=xlsx&category=normal")
        .set("X-Stock-Count-Job-Key", submit).buffer(true).parse((res, done) => {
          const chunks = [];
          res.on("data", chunk => chunks.push(chunk));
          res.on("end", () => done(null, Buffer.concat(chunks)));
          res.on("error", done);
        }).expect(200);
      const wb = XLSX.read(native.body, { type: "buffer" });
      const ws = wb.Sheets["ปกติ"];
      ws.A1.v += " | [TEST]";
      XLSX.utils.sheet_add_aoa(ws, [[ws.F3.v]], { origin: "H3" });
      const payload = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
      const { body: pilot } = await send("?runId=" + runId + "&pilot=1").set("Content-Type", fileType).send(payload).expect(201);
      const { body: claim } = await send("/claim", receiver).send({ allowApply: true }).expect(200);
      assert.equal(claim.job.jobId, pilot.jobId);
      const receipt = { jobId: pilot.jobId, branch, warehouse: "001", event: "2026-12", heldRows: [],
        groups: [{ category: "normal", rows: 1, explicitZeroRows: 0, sourceSha256: pilot.sourceSha256, countDigest: "b".repeat(64) }] };
      await send("/" + pilot.jobId + "/complete", receiver).send({
        ...claim, receipt: { ...receipt, mode: "Preview", status: "previewed", documents: [] },
      }).expect(200);
      await send("/" + pilot.jobId + "/authorize-save").send({ confirmUnapproved: true, sourceSha256: pilot.sourceSha256 }).expect(200);
      const { body: apply } = await send("/claim", receiver).send({ allowApply: true }).expect(200);
      assert.equal(apply.job.jobId, pilot.jobId);
      const doc = { category: "normal", result: "SAVED", branch, warehouse: "001", rows: 1, approved: 0 };
      const complete = number => send("/" + pilot.jobId + "/complete", receiver).send({
        ...apply, receipt: { ...receipt, mode: "Apply", status: "saved", documents: [{ ...doc, documentNumber: number }] },
      });
      await complete("IU" + branch + "26-999999").expect(422);
      await complete("TEST" + branch + "26-000001").expect(200);
    };
    await testPilot("003", countSubmit, countReceiver, "2002");

    // 005 retains historical pilot jobs in the same table without leasing them through the new general receiver.
    await db.query("INSERT INTO ingest.stock_count_jobs_005(job_id,source_sha256,payload) VALUES($1,$2,$3::jsonb)",
      [randomUUID(), "c".repeat(64), JSON.stringify({ branch: "005", event: "2026-12", files: [] })]);
    await db.query("INSERT INTO ingest.sync_runs VALUES('3001','005','adapos_sync','adapos_branch_005','success','applied',now()-interval '1 second',now()-interval '1 second')");
    const capturedAt = new Date().toISOString();
    await app.post("/api/sync/stock-count-snapshots").set("X-Stock-Count-Upload-Key", upload005).send({
      syncRunId: "3001", source: "ada_stock_card", machine: "POSSRV", instance: "SQLEXPRESS", database: "AdaAcc",
      branchCode: "005", warehouseCode: "001", countMonth: "2026-12", capturedAt, sourceRowCount: 1,
      rows: [{ stockCode: "IC-000001", productCode: "IC-000001", barcode: "8850123456789",
        name: "ปกติ Test item", unit: "box", category: "ปกติ", subtype: "Test class", quantity: "7", unknownMovementCount: 0 }],
    }).expect(201);
    await testPilot("005", submit005, receiver005, "3001");
    assert.equal((await db.query("SELECT status FROM ingest.stock_count_jobs_005 WHERE source_sha256=$1", ["c".repeat(64)])).rows[0].status, "queued");
  } finally {
    await db.end();
  }
});
