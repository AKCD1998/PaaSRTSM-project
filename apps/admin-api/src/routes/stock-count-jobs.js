"use strict";

const express = require("express");
const XLSX = require("xlsx");
const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const { registerIssuedWorkbooks } = require("./stock-count-issued-workbooks");

const xlsxType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const hash = value => createHash("sha256").update(value).digest("hex");
const digestPattern = /^[0-9a-f]{64}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const scope = { branch: "005", warehouse: "001", event: "2026-12" };
const common = { category: "common", label: "สามัญ", sheetName: "ใบนับ ธ.ค. 2569", rows: 1424, zeros: 36 };
const catchup = { category: "pharmacy", label: "เภสัช", sheetName: "เภสัช เก็บตก", rows: 1, zeros: 1 };
const headers = { A: "ลำดับ", B: "รหัส", D: "BARCODE", E: "หน่วย", H: "รวมนับช่องนี้" };
const qtyPattern = /^(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,6})?$/;

function publicJob(row) {
  return {
    jobId: row.job_id, phase: row.phase, status: row.status, sourceSha256: row.source_sha256,
    preview: row.preview_receipt, result: row.save_receipt, updatedAt: row.updated_at,
  };
}

const publicFields = "job_id, phase, status, source_sha256, preview_receipt, save_receipt, updated_at";
const send = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);

function parseReviewedExcel(buffer, sourceSha256, jobId, batch) {
  const wb = XLSX.read(buffer, { type: "buffer", cellFormula: true, dense: false });
  const sheet = wb.Sheets[batch.sheetName];
  const title = " | สาขา 005 คลัง 001 Retail | " + batch.label + " | ธันวาคม 2569 | ใบนับเก็บตก";
  if (!sheet || String(sheet.A1?.v ?? "").trim().replace(/\s+/g, " ").endsWith(title) === false) {
    throw new Error("The workbook header is not the reviewed 005/001 stock-count format");
  }
  if (Object.entries(headers).some(([column, value]) => sheet[column + "2"]?.v !== value)) {
    throw new Error("The workbook column headers have changed");
  }
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  if (range.e.r > 3000) throw new Error("Workbook row range exceeds the supported scope");
  const skus = new Set();
  const barcodes = new Set();
  const records = [];
  for (let row = 3; row <= range.e.r + 1; row++) {
    const cell = col => sheet[col + row];
    const ordinal = cell("A");
    const inputs = ["B", "D", "E", "H"].map(cell);
    if (ordinal?.t !== "n" && inputs.every(entry => entry?.v == null)) continue;
    const [sku, barcode, unit, count] = inputs;
    if (ordinal?.t !== "n" || !Number.isSafeInteger(ordinal.v) || ordinal.f
        || sku?.t !== "s" || sku.f || !/^[!-~]{1,20}$/.test(sku.v)
        || barcode?.t !== "s" || barcode.f || !/^[!-~]{1,25}$/.test(barcode.v)
        || unit?.t !== "s" || unit.f || unit.v.length < 1 || unit.v.length > 50
        || unit.v.trim() !== unit.v || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(unit.v)
        || count?.t !== "n" || count.f || !Number.isFinite(count.v) || !qtyPattern.test(String(count.v))) {
      throw new Error("Invalid item identity or numeric H on row " + row);
    }
    const skuKey = sku.v.toUpperCase();
    const barcodeKey = barcode.v.toUpperCase();
    if (skus.has(skuKey) || barcodes.has(barcodeKey)) throw new Error("Duplicate SKU or barcode on row " + row);
    skus.add(skuKey);
    barcodes.add(barcodeKey);
    records.push({ row, sku: sku.v, barcode: barcode.v, unit: unit.v, quantity: String(count.v), reasons: [] });
  }
  if (records.length !== batch.rows || records.filter(row => row.quantity === "0").length !== batch.zeros) {
    throw new Error("The count of rows or explicit zeros differs from the reviewed batch");
  }
  return { version: 1, jobId, ...scope, files: [{ category: batch.category, sha256: sourceSha256, records }] };
}

function validateReceipt(body, job, phase, sourceSha256, batch) {
  if (!body || body.version !== 1 || body.jobId !== job || body.branch !== scope.branch ||
      body.warehouse !== scope.warehouse || body.event !== scope.event ||
      body.mode !== (phase === "preview" ? "Preview" : "Apply") || !Array.isArray(body.documents)) {
    return null;
  }
  if (["check_required", "rejected", "needs_review"].includes(body.status) && body.documents.length === 0) {
    return "blocked";
  }
  if (!Array.isArray(body.groups) || body.groups.length !== 1 || body.groups[0].category !== batch.category ||
      body.groups[0].sourceSha256 !== sourceSha256 || body.groups[0].rows !== batch.rows ||
      body.groups[0].explicitZeroRows !== batch.zeros || !Array.isArray(body.heldRows) || body.heldRows.length) {
    return null;
  }
  if (phase === "preview" && body.status === "previewed" && body.documents.length === 0) return "previewed";
  if (phase !== "apply" || !["saved", "replayed"].includes(body.status) || body.documents.length !== 1) return null;
  const doc = body.documents[0];
  return doc && ["SAVED", "REPLAYED"].includes(doc.result) && doc.category === batch.category &&
    doc.branch === scope.branch && doc.warehouse === scope.warehouse && doc.rows === batch.rows &&
    doc.approved === 0 && /^IU00526-[0-9]{6}$/.test(doc.documentNumber) ? "saved" : null;
}

function createStockCountJobsRouter({ config, db }) {
  const router = express.Router();
  const submitSecret = config.stockCount005JobSubmitKey;
  const receiverSecret = config.stockCount005JobReceiverKey;
  const reviewed = new Map([
    [config.stockCount005ReviewedWorkbookSha, common],
    [config.stockCount005ReviewedCatchupSha, catchup],
  ].filter(([sha]) => typeof sha === "string" && digestPattern.test(sha)));
  const reviewedHashes = [...reviewed.keys()];
  const enabled = typeof submitSecret === "string" && submitSecret.length >= 32
    && typeof receiverSecret === "string" && receiverSecret.length >= 32 && submitSecret !== receiverSecret
    && reviewedHashes.length > 0;

  function authorize(secret) {
    const expected = enabled ? Buffer.from(hash(secret), "hex") : null;
    return (req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      if (!expected) return res.status(503).json({ error: "Stock count jobs not configured" });
      const key = req.get("X-Stock-Count-Job-Key");
      if (!key || !timingSafeEqual(expected, Buffer.from(hash(key), "hex"))) {
        return res.status(401).json({ error: "Invalid job credentials" });
      }
      return next();
    };
  }

  const submitAccess = authorize(submitSecret);
  registerIssuedWorkbooks(router, {
    db, scope, authorize: submitAccess,
    snapshotForRun: async runId => (await db.query(
      "SELECT sync_run_id::text,captured_at,rows FROM ingest.stock_count_snapshots " +
      "WHERE sync_run_id=$1 AND branch_code=$2 AND warehouse_code=$3",
      [runId, scope.branch, scope.warehouse],
    )).rows[0],
  });
  const receiverAccess = authorize(receiverSecret);
  const readJson = express.json({ limit: "64kb" });
  router.param("id", (req, res, next, id) => uuidPattern.test(id) ? next() : res.status(400).json({ error: "Invalid job ID" }));

  router.post("/", submitAccess, express.raw({ type: xlsxType, limit: "16mb" }), send(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: "Send the reviewed XLSX as the raw request body" });
    const sha = hash(req.body);
    const batch = reviewed.get(sha);
    if (!batch) return res.status(422).json({ error: "Workbook does not match the approved pilot SHA-256" });

    const proposedId = randomUUID();
    let payload;
    try { payload = parseReviewedExcel(req.body, sha, proposedId, batch); }
    catch (error) { return res.status(422).json({ error: error.message }); }
    const result = await db.query(
      "INSERT INTO ingest.stock_count_jobs_005 (job_id, source_sha256, payload) VALUES ($1, $2, $3::jsonb) " +
      "ON CONFLICT (source_sha256) DO NOTHING RETURNING " + publicFields,
      [proposedId, sha, JSON.stringify(payload)],
    );
    if (result.rowCount) return res.status(201).json(publicJob(result.rows[0]));
    const existing = await db.query("SELECT " + publicFields + " FROM ingest.stock_count_jobs_005 WHERE source_sha256=$1", [sha]);
    return res.json(publicJob(existing.rows[0]));
  }));

  router.get("/:id", submitAccess, send(async (req, res) => {
    const result = await db.query("SELECT " + publicFields + " FROM ingest.stock_count_jobs_005 WHERE job_id=$1", [req.params.id]);
    return result.rowCount ? res.json(publicJob(result.rows[0])) : res.status(404).json({ error: "Job not found" });
  }));

  router.post("/:id/authorize-save", submitAccess, readJson, send(async (req, res) => {
    const reviewedSha = req.body?.sourceSha256;
    if (!reviewed.has(reviewedSha) || req.body?.confirmUnapproved !== true) {
      return res.status(400).json({ error: "Explicit unapproved-save intent and reviewed SHA-256 required" });
    }
    const saved = await db.query(
      "UPDATE ingest.stock_count_jobs_005 SET phase='apply',status='queued',lease_id=NULL,lease_until=NULL,updated_at=now() " +
      "WHERE job_id=$1 AND source_sha256=$2 AND status='previewed' AND phase='preview' RETURNING " + publicFields,
      [req.params.id, reviewedSha],
    );
    if (saved.rowCount) return res.json(publicJob(saved.rows[0]));
    const existing = await db.query("SELECT " + publicFields + " FROM ingest.stock_count_jobs_005 WHERE job_id=$1", [req.params.id]);
    if (existing.rowCount && existing.rows[0].phase === "apply" && existing.rows[0].source_sha256 === reviewedSha) {
      return res.json(publicJob(existing.rows[0]));
    }
    return res.status(409).json({ error: "The same job must pass Preview before queuing a save" });
  }));

  router.post("/claim", receiverAccess, readJson, send(async (req, res) => {
    const lease = randomUUID();
    const result = await db.query(
      "WITH candidate AS (SELECT job_id FROM ingest.stock_count_jobs_005 " +
      "WHERE source_sha256=ANY($1::text[]) AND (phase='preview' OR $2::boolean) AND (status='queued' OR (status='leased' AND lease_until<now())) " +
      "ORDER BY updated_at,job_id LIMIT 1 FOR UPDATE SKIP LOCKED) " +
      "UPDATE ingest.stock_count_jobs_005 AS j SET lease_id=$3,lease_until=now()+interval '2 minutes',status='leased',updated_at=now() " +
      "FROM candidate WHERE j.job_id=candidate.job_id RETURNING j.phase, j.lease_id, j.source_sha256, j.payload",
      [reviewedHashes, req.body?.allowApply === true, lease],
    );
    if (!result.rowCount) return res.status(204).end();
    const row = result.rows[0];
    return res.json({ phase: row.phase, leaseId: row.lease_id, sourceSha256: row.source_sha256, job: row.payload });
  }));

  router.post("/:id/complete", receiverAccess, readJson, send(async (req, res) => {
    const { leaseId, phase, sourceSha256, receipt } = req.body ?? {};
    const batch = reviewed.get(sourceSha256);
    if (typeof leaseId !== "string" || !uuidPattern.test(leaseId) || !["preview", "apply"].includes(phase) || !batch) {
      return res.status(400).json({ error: "Invalid lease or phase" });
    }
    const outcome = validateReceipt(receipt, req.params.id, phase, sourceSha256, batch);
    if (!outcome) return res.status(422).json({ error: "POS1 receipt does not match the authorized scope or expected results" });
    const jsonReceipt = JSON.stringify(receipt);
    const result = await db.query(
      "UPDATE ingest.stock_count_jobs_005 SET status=$4, " +
      "preview_receipt=CASE WHEN $3='preview' THEN $5::jsonb ELSE preview_receipt END, " +
      "save_receipt=CASE WHEN $3='apply' THEN $5::jsonb ELSE save_receipt END, updated_at=now() " +
      "WHERE job_id=$1 AND lease_id=$2 AND phase=$3 AND status='leased' AND source_sha256=$6 RETURNING " + publicFields,
      [req.params.id, leaseId, phase, outcome, jsonReceipt, sourceSha256],
    );
    if (result.rowCount) return res.json(publicJob(result.rows[0]));
    const previous = await db.query(
      "SELECT " + publicFields + " FROM ingest.stock_count_jobs_005 WHERE job_id=$1 AND source_sha256=$2 AND " +
      "CASE WHEN $3='preview' THEN preview_receipt ELSE save_receipt END = $4::jsonb",
      [req.params.id, sourceSha256, phase, jsonReceipt],
    );
    if (previous.rowCount) return res.json(publicJob(previous.rows[0]));
    return res.status(409).json({ error: "Job no longer belongs to this lease" });
  }));
  return router;
}

module.exports = { createStockCountJobsRouter, xlsxType, qtyPattern, headers };
