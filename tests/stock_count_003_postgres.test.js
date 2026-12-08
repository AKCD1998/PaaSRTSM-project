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
  const otherBranch = "test-only-004-store-close-submit";
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: fixtureUrl,
    STORE_CLOSE_003_SUBMIT_KEY: closeSubmit, STORE_CLOSE_003_RECEIVER_KEY: closeReceiver,
    STORE_CLOSE_003_ENABLE_APPLY: "true", STORE_CLOSE_004_SUBMIT_KEY: otherBranch,
    STOCK_COUNT_003_JOB_SUBMIT_KEY: countSubmit, STOCK_COUNT_003_JOB_RECEIVER_KEY: countReceiver,
    STOCK_COUNT_003_RETAIL_UPLOAD_KEY: uploadKey, STOCK_COUNT_003_ENABLE_APPLY: "true",
  });

  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS ingest");
    await db.query("CREATE TABLE IF NOT EXISTS ingest.sync_runs (sync_run_id bigint PRIMARY KEY, branch_code text, " +
      "source_name text, sync_type text, status text, apply_status text, started_at timestamptz, finished_at timestamptz)");
    for (const migration of ["097_add_stock_count_snapshots.sql", "098_add_stock_count_jobs_005.sql",
      "099_add_store_close_jobs_005.sql", "100_archive_store_close_005_apply_receipts.sql",
      "105_add_stock_count_and_store_close_jobs_003.sql", "105_add_stock_count_and_store_close_jobs_003.sql"]) {
      await db.query(readFileSync(join(__dirname, "../migrations", migration), "utf8"));
    }
    await db.query("TRUNCATE ingest.stock_count_jobs_003, ingest.store_close_jobs_003, ingest.stock_count_catalog_003, ingest.stock_count_snapshots, ingest.sync_runs");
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
    await close("/" + storeClose.jobId + "/authorize").send({ confirm: true }).expect(200);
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
    const confirmCatalog = changes => count("/snapshot/1001/confirm-catalog").send({ confirmed: true, corrections: changes });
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
  } finally {
    await db.end();
  }
});
