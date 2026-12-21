"use strict";

const express = require("express");
const XLSX = require("xlsx");
const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const { xlsxType, qtyPattern, headers } = require("./stock-count-jobs");
const { categories, title, formatWorkbook, formatPdf } = require("../services/stock-count-documents-004");
const { registerIssuedWorkbooks } = require("./stock-count-issued-workbooks");
const { lookupCatalogueReferences } = require("../services/stock-count-catalogue");

const makeScope = branch => ({ branch, warehouse: "001", event: "2026-12" });
const sha256 = value => createHash("sha256").update(value).digest("hex");
const runPattern = /^[1-9][0-9]{0,17}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest = /^[a-f0-9]{64}$/;
const fields = "job_id, source_sha256, payload, phase, status, lease_id, lease_until, preview_receipt, save_receipt, updated_at";
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);
const rowKey = (sku, barcode) => JSON.stringify([sku, barcode]);

function withCatalogCorrections(snapshot, findCorrection) {
  const counts = Object.fromEntries(Object.values(categories).map(label => [label, 0]));
  let reviewCount = 0;
  const rows = snapshot.rows.map(row => {
    const correction = findCorrection(row);
    const effective = correction ? {
      ...row,
      ...correction,
      reviewReasons: row.reviewReasons.filter(reason => reason !== "category"),
    } : row;
    if (effective.reviewReasons.length) reviewCount++;
    else counts[effective.category]++;
    return effective;
  });
  return { ...snapshot, rows, summary: { ...snapshot.summary, categories: counts, reviewCount } };
}

function publicJob(row, scope) {
  const status = row.phase === "apply" && row.status === "leased" && Date.parse(row.lease_until) <= Date.now()
    ? "needs_review" : row.status;
  return {
    jobId: row.job_id, kind: row.payload.kind, branch: scope.branch, warehouse: scope.warehouse,
    event: scope.event, syncRunId: row.payload.syncRunId ?? row.preview_receipt?.syncRunId,
    phase: row.phase, status, sourceSha256: row.source_sha256, pilot: row.payload.pilot,
    heldCount: row.payload.heldCount, preview: row.preview_receipt, result: row.save_receipt, updatedAt: row.updated_at,
  };
}

function parseReviewed(buffer, snapshot, pilot, sourceSha256, jobId, scope) {
  const workbook = XLSX.read(buffer, { type: "buffer", cellFormula: true });
  const frozen = new Map(snapshot.rows.filter(row => row.reviewReasons.length === 0)
    .map(row => [rowKey(row.productCode, row.barcode), row]));
  const files = [];
  const seen = new Set();
  const seenBarcodes = new Set();
  let heldCount = 0;
  for (const [category, label] of Object.entries(categories)) {
    const sheet = workbook.Sheets[label];
    if (!sheet) continue;
    const expected = title(label, snapshot.sync_run_id, scope.branch, snapshot.captured_at) + (pilot ? " | [TEST]" : "");
    if (sheet.A1?.v !== expected || sheet.A1.f ||
        Object.entries(headers).some(([column, value]) => sheet[column + "2"]?.v !== value)) {
      throw new Error("Workbook header or snapshot does not match " + label);
    }
    const range = XLSX.utils.decode_range(sheet["!ref"]);
    if (range.e.r > 3001) throw new Error("Too many stock-count rows");
    const records = [];
    for (let row = 3; row <= range.e.r + 1; row++) {
      const sku = sheet["B" + row], barcode = sheet["D" + row], unit = sheet["E" + row];
      const baseline = sheet["F" + row], count = sheet["H" + row];
      if (![sku, barcode, unit, baseline, count].some(cell => cell?.v != null || cell?.f)) continue;
      const source = frozen.get(rowKey(sku?.v, barcode?.v));
      if (!source || source.category !== label || source.unit !== unit?.v || baseline?.t !== "n" ||
          baseline.v !== Number(source.quantity) || [sku, barcode, unit, baseline].some(cell => cell?.f) ||
          sku.t !== "s" || barcode.t !== "s" || !/^[!-~]{1,20}$/.test(sku.v) ||
          !/^[!-~]{1,25}$/.test(barcode.v) || unit.v.length > 50) {
        throw new Error("Invalid product, unit, category or frozen F at " + label + " row " + row);
      }
      if (seen.has(sku.v.toUpperCase()) || seenBarcodes.has(barcode.v.toUpperCase())) {
        throw new Error("Duplicate stock-count row");
      }
      seen.add(sku.v.toUpperCase());
      seenBarcodes.add(barcode.v.toUpperCase());
      if ((count?.v == null || count?.v === "" || count?.v === "-") && !count?.f) { heldCount++; continue; }
      if (count.t !== "n" || count.f || !qtyPattern.test(String(count.v)) ||
          (pilot && count.v !== baseline.v)) {
        throw new Error("Use a confirmed numeric H at " + label + " row " + row);
      }
      records.push({ row, sku: sku.v, barcode: barcode.v, unit: unit.v, quantity: String(count.v), reasons: [] });
    }
    if (records.length) files.push({ category, sha256: sourceSha256, records });
  }
  if (!files.length || (pilot && (files.length !== 1 || files[0].records.length !== 1 || heldCount))) {
    throw new Error("A marked pilot must contain exactly one counted row; normal jobs need at least one numeric H");
  }
  return { kind: "count", version: 1, jobId, ...scope, syncRunId: snapshot.sync_run_id, pilot, heldCount, files };
}

function verifyCountReceipt(job, phase, receipt, scope) {
  const p = job.payload;
  if (receipt?.jobId !== p.jobId || receipt.branch !== scope.branch || receipt.warehouse !== scope.warehouse ||
      receipt.event !== scope.event || receipt.mode !== (phase === "apply" ? "Apply" : "Preview") ||
      !Array.isArray(receipt.documents)) return null;
  if (["check_required", "rejected", "needs_review"].includes(receipt.status) && !receipt.documents.length) return "blocked";
  if (!Array.isArray(receipt.groups) || receipt.groups.length !== p.files.length ||
      !Array.isArray(receipt.heldRows) || receipt.heldRows.length) return null;
  if (!p.files.every(file => {
    const g = receipt.groups.find(group => group.category === file.category);
    return g?.rows === file.records.length && g.sourceSha256 === job.source_sha256 &&
      g.explicitZeroRows === file.records.filter(r => r.quantity === "0").length &&
      digest.test(g.countDigest ?? "");
  })) return null;
  if (phase === "preview") return receipt.status === "previewed" && !receipt.documents.length ? "previewed" : null;
  if (!["saved", "replayed"].includes(receipt.status) || receipt.documents.length !== p.files.length) return null;
  const testNumber = p.pilot === true && ["003", "005"].includes(scope.branch);
  const documentNumber = new RegExp("^" + (testNumber ? "TEST" : "IU") + scope.branch + "26-[0-9]{6}$");
  return p.files.every(file => receipt.documents.some(doc =>
    doc.category === file.category && ["SAVED", "REPLAYED"].includes(doc.result) &&
    doc.branch === scope.branch && doc.warehouse === scope.warehouse &&
    doc.rows === file.records.length && doc.approved === 0 && typeof doc.documentNumber === "string" && documentNumber.test(doc.documentNumber)
  )) ? "saved" : null;
}

function createStockCountBranchRouter({
  db, scope, table, submitKey, receiverKey, otherKeys, applyEnabled = true, requireFreshMorning = false,
  legacyQueue = false,
}) {
  const router = express.Router();
  const displayJob = row => publicJob(row, scope);
  const enabled = submitKey?.length >= 32 && receiverKey?.length >= 32 && submitKey !== receiverKey &&
    !otherKeys.includes(submitKey) && !otherKeys.includes(receiverKey);
  async function hasFreshMorning() {
    const ready = await db.query(
      "SELECT 1 FROM ingest.store_close_jobs_" + scope.branch + " close " +
      "JOIN ingest.sync_runs run ON run.branch_code=$2 AND run.source_name='adapos_sync' " +
      "AND run.sync_type='adapos_branch_' || $2 AND run.status='success' AND run.apply_status='applied' " +
      "AND run.started_at > close.updated_at " +
      "JOIN ingest.stock_count_snapshots s ON s.sync_run_id=run.sync_run_id AND s.branch_code=$2 " +
      "AND s.warehouse_code='001' AND s.count_month=$1 " +
      "WHERE close.business_date=(now() AT TIME ZONE 'Asia/Bangkok')::date " +
      "AND close.status='completed' AND close.apply_receipt->>'registerBillsSkipped'='0' LIMIT 1",
      [scope.event, scope.branch],
    );
    return ready.rowCount > 0;
  }
  function freshPilotSnapshot(runId, event, branch) {
    // Only the one-row, zero-adjustment pilot can use a Morning snapshot from an open shift.
    return "EXISTS (SELECT 1 FROM ingest.stock_count_snapshots s " +
      "JOIN ingest.sync_runs run ON run.sync_run_id=s.sync_run_id AND run.branch_code=s.branch_code " +
      "WHERE s.sync_run_id::text=" + runId + " AND s.count_month=" + event + " AND s.branch_code=" + branch +
      " AND s.warehouse_code='001' AND run.source_name='adapos_sync' " +
      "AND run.sync_type='adapos_branch_' || s.branch_code AND run.status='success' AND run.apply_status='applied' " +
      "AND (s.captured_at AT TIME ZONE 'Asia/Bangkok')::date=(now() AT TIME ZONE 'Asia/Bangkok')::date " +
      "AND (run.started_at AT TIME ZONE 'Asia/Bangkok')::date=(now() AT TIME ZONE 'Asia/Bangkok')::date)";
  }
  function auth(key) {
    return (req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      if (!enabled) return res.status(503).json({ error: "Stock count " + scope.branch + " jobs are not configured" });
      const supplied = req.get("X-Stock-Count-Job-Key");
      if (!supplied || !timingSafeEqual(Buffer.from(sha256(supplied)), Buffer.from(sha256(key)))) {
        return res.status(401).json({ error: "Invalid stock count job credentials" });
      }
      next();
    };
  }
  const submit = auth(submitKey);
  const receive = auth(receiverKey);
  const read = express.json({ limit: "64kb" });
  const genericJob = legacyQueue ? " AND payload->>'kind' IN ('prepare','count','catalogue')" : "";
  const catalogTable = scope.branch === "003" ? "ingest.stock_count_catalog_003" : "ingest.stock_count_catalog_confirmed";
  const select = "SELECT " + fields + " FROM " + table;
  const getJob = async id => (await db.query(select + " WHERE job_id=$1" + genericJob, [id])).rows[0];
  const getRawSnapshot = async id => (await db.query(
    "SELECT sync_run_id::text,branch_code,warehouse_code,count_month,captured_at,summary,rows " +
    "FROM ingest.stock_count_snapshots WHERE sync_run_id=$1 AND branch_code=$3 AND warehouse_code='001' AND count_month=$2",
    [id, scope.event, scope.branch],
  )).rows[0];
  async function getSnapshot(id) {
    const snapshot = await getRawSnapshot(id);
    if (!snapshot) return snapshot;
    const approved = (await db.query(
      "SELECT corrections,confirmed_at,preflight_job_id FROM " + catalogTable + " WHERE sync_run_id=$1", [id],
    )).rows[0];
    if (approved) {
      const categorized = withCatalogCorrections(snapshot, row => approved.corrections[rowKey(row.productCode, row.barcode)]);
      return { ...categorized, catalogConfirmedAt: approved.confirmed_at, cataloguePreflightJobId: approved.preflight_job_id };
    }
    if (["004", "005"].includes(scope.branch)) {
      return withCatalogCorrections(snapshot, row => {
        const category = row.name?.trimStart().match(/^(สามัญ|ปกติ|เภสัช)(?=\s|$)/u)?.[1];
        return category ? { category } : null;
      });
    }
    return snapshot;
  }
  async function enqueue(res, payload, fileHash) {
    const result = await db.query(
      "INSERT INTO " + table + " (job_id,source_sha256,payload) VALUES ($1,$2,$3::jsonb) " +
      "ON CONFLICT (source_sha256) DO NOTHING RETURNING " + fields,
      [payload.jobId, fileHash, JSON.stringify(payload)],
    );
    if (result.rowCount) return res.status(201).json(displayJob(result.rows[0]));
    const previous = (await db.query(select + " WHERE source_sha256=$1" + genericJob, [fileHash])).rows[0];
    if (!previous || previous.payload.pilot !== payload.pilot || previous.payload.syncRunId !== payload.syncRunId ||
        previous.payload.reuseSyncRunId !== payload.reuseSyncRunId) {
      return res.status(409).json({ error: "Workbook already submitted against a different run or purpose" });
    }
    return res.json(displayJob(previous));
  }

  router.param("id", (req, res, next, id) => uuid.test(id) ? next() : res.status(400).json({ error: "Invalid job ID" }));
  router.get("/snapshot/:runId/catalogue-reference", submit, wrap(async (req, res) => {
    if (!runPattern.test(req.params.runId)) return res.sendStatus(400);
    const snapshot = await getRawSnapshot(req.params.runId);
    if (!snapshot) return res.sendStatus(404);
    const historical = await db.query("SELECT branch_code,source_sha256,source_label,product_code,barcode,unit,category,subtype " +
      "FROM ingest.stock_count_subtype_reference");
    const archives = await db.query("SELECT branch_code,category,workbook_sha256,sync_run_id::text,row_count,workbook " +
      "FROM ingest.stock_count_issued_workbooks WHERE warehouse_code='001'");
    return res.json(lookupCatalogueReferences(snapshot, historical.rows, archives.rows));
  }));
  router.post("/snapshot/:runId/catalogue-preflight", submit, read, wrap(async (req, res) => {
    const { requestId } = req.body ?? {};
    if (!runPattern.test(req.params.runId) || typeof requestId !== "string" || !uuid.test(requestId)) {
      return res.status(400).json({ error: "A snapshot run and request ID are required" });
    }
    const snapshot = await getRawSnapshot(req.params.runId);
    if (!snapshot) return res.sendStatus(404);
    const rows = snapshot.rows;
    const invalid = rows.filter(row => row.reviewReasons.some(reason => reason !== "category") ||
      !/^[!-~]{1,20}$/.test(row.productCode ?? "") || !/^[!-~]{1,25}$/.test(row.barcode ?? "") ||
      typeof row.unit !== "string" || !row.unit.trim() || row.unit.length > 50);
    if (invalid.length || !rows.length || rows.length > 9000 ||
        new Set(rows.map(row => row.productCode.toUpperCase())).size !== rows.length ||
        new Set(rows.map(row => row.barcode.toUpperCase())).size !== rows.length) {
      return res.status(422).json({ error: "Resolve snapshot identity or integrity exceptions before catalogue preflight",
        rows: invalid.map(({ productCode, barcode, unit, reviewReasons }) => ({ productCode, barcode, unit, reviewReasons })) });
    }
    const fileHash = sha256("catalogue-preflight:" + scope.branch + ":" + snapshot.sync_run_id + ":" + requestId.toLowerCase());
    const files = [];
    // The writer's read-only Preview validates every identifier, independent of the main category.
    // The groups only fit the writer's existing 3 x 3000 row limit.
    for (const [index, category] of Object.keys(categories).entries()) {
      const slice = rows.slice(index * 3000, (index + 1) * 3000);
      if (slice.length) files.push({ category, sha256: fileHash, records: slice.map((row, n) => ({
        row: n + 3, sku: row.productCode, barcode: row.barcode, unit: row.unit, quantity: "0", reasons: [],
      })) });
    }
    return enqueue(res, { kind: "catalogue", version: 1, jobId: randomUUID(), ...scope,
      syncRunId: snapshot.sync_run_id, pilot: false, heldCount: 0, files }, fileHash);
  }));
  {
    router.post("/snapshot/:runId/confirm-catalog", submit, express.json({ limit: "700kb" }), wrap(async (req, res) => {
      const { confirmed, corrections, preflightJobId } = req.body ?? {};
      if (!runPattern.test(req.params.runId) || confirmed !== true || !Array.isArray(corrections) ||
          !corrections.length || corrections.length > 5000) {
        return res.status(400).json({ error: "A snapshot and an explicitly confirmed catalog are required" });
      }
      const snapshot = await getRawSnapshot(req.params.runId);
      if (!snapshot) return res.sendStatus(404);
      const source = new Map(snapshot.rows.map(row => [rowKey(row.productCode, row.barcode), row]));
      const updates = {};
      for (const item of corrections) {
        const { productCode, barcode, category, subtype } = item ?? {};
        const key = rowKey(productCode, barcode);
        const row = source.get(key);
        if (!row || Object.hasOwn(updates, key) || row.reviewReasons.some(reason => reason !== "category") ||
            !Object.values(categories).includes(category) ||
            (subtype !== undefined && subtype !== null && (typeof subtype !== "string" || subtype.length > 160))) {
          return res.status(422).json({ error: "Catalog correction does not match a publishable product by code and barcode" });
        }
        updates[key] = { category, subtype: subtype === undefined ? row.subtype : subtype?.trim() || null };
      }
      const compare = [snapshot.sync_run_id, JSON.stringify(updates)];
      const existing = await db.query("SELECT confirmed_at,corrections=$2::jsonb AS same FROM " + catalogTable +
        " WHERE sync_run_id=$1", compare);
      if (existing.rowCount) {
        if (!existing.rows[0].same) return res.status(409).json({ error: "The catalog is frozen for this snapshot" });
        return res.json({ syncRunId: snapshot.sync_run_id, confirmedAt: existing.rows[0].confirmed_at, correctedRows: corrections.length });
      }
      if (typeof preflightJobId !== "string" || !uuid.test(preflightJobId)) {
        return res.status(409).json({ error: "A completed catalogue preflight for this snapshot is required" });
      }
      const result = await db.query(
        "INSERT INTO " + catalogTable + "(sync_run_id,corrections,preflight_job_id) " +
        "SELECT $1::bigint,$2::jsonb,$3::uuid WHERE EXISTS (SELECT 1 FROM " + table +
        " WHERE job_id=$3::uuid AND phase='preview' AND status='previewed' AND payload->>'kind'='catalogue' " +
        "AND payload->>'syncRunId'=$1::bigint::text) AND NOT EXISTS (SELECT 1 FROM " + table +
        " WHERE payload->>'kind'='count' AND payload->>'syncRunId'=$1::bigint::text AND COALESCE(payload->>'pilot','false')='false') " +
        "AND NOT EXISTS (SELECT 1 FROM ingest.stock_count_issued_workbooks WHERE sync_run_id=$1::bigint) " +
        "ON CONFLICT (sync_run_id) DO NOTHING",
        [...compare, preflightJobId],
      );
      const approved = await db.query(
        "SELECT confirmed_at FROM " + catalogTable + " WHERE sync_run_id=$1 AND corrections=$2::jsonb",
        compare,
      );
      if (!approved.rowCount) return res.status(409).json({ error: "Catalogue preflight has not passed or the catalog is frozen" });
      return res.status(result.rowCount ? 201 : 200).json({ syncRunId: snapshot.sync_run_id,
        confirmedAt: approved.rows[0].confirmed_at, correctedRows: corrections.length });
    }));
  }
  async function hasCataloguePreflight(id) {
    const result = await db.query("SELECT 1 FROM " + table +
      " WHERE payload->>'kind'='catalogue' AND payload->>'syncRunId'=$1 LIMIT 1", [id]);
    return result.rowCount > 0;
  }
  registerIssuedWorkbooks(router, { db, scope, authorize: submit, snapshotForRun: getSnapshot, hasCataloguePreflight });

  router.get("/snapshot/:runId", submit, wrap(async (req, res) => {
    if (!runPattern.test(req.params.runId)) return res.sendStatus(400);
    const snapshot = await getSnapshot(req.params.runId);
    if (!snapshot) return res.sendStatus(404);
    const category = req.query.category;
    if (category !== undefined && !Object.hasOwn(categories, category)) return res.sendStatus(400);
    const filename = "stock-count-" + scope.branch + "-" + req.params.runId + (category ? "-" + category : "");
    if (req.query.format === "xlsx") {
      return res.attachment(filename + ".xlsx").type(xlsxType).send(formatWorkbook(snapshot, categories[category]));
    }
    if (req.query.format === "pdf" && category) {
      return res.attachment(filename + ".pdf").type("application/pdf").send(await formatPdf(snapshot, categories[category]));
    }
    if (req.query.format !== undefined) return res.sendStatus(400);
    return res.json(snapshot);
  }));
  router.post("/prepare", submit, read, wrap(async (req, res) => {
    const { requestId, reuseSyncRunId } = req.body ?? {};
    if (typeof requestId !== "string" || !uuid.test(requestId) || (reuseSyncRunId !== undefined && (typeof reuseSyncRunId !== "string" || !runPattern.test(reuseSyncRunId)))) {
      return res.status(400).json({ error: "Request ID or sync run is invalid" });
    }
    return enqueue(res, { kind: "prepare", jobId: randomUUID(), ...scope, reuseSyncRunId },
      sha256("prepare:" + scope.branch + "/" + scope.warehouse + "/" + scope.event + ":" + requestId.toLowerCase()));
  }));
  router.post("/", submit, express.raw({ type: xlsxType, limit: "8mb" }), wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
    const id = req.query.runId;
    if (typeof id !== "string" || !runPattern.test(id) || (req.query.pilot !== undefined && req.query.pilot !== "1")) {
      return res.status(400).json({ error: "A snapshot run ID is required" });
    }
    const snapshot = await getSnapshot(id);
    if (!snapshot) return res.sendStatus(404);
    if (req.query.pilot !== "1" && !snapshot.catalogConfirmedAt && await hasCataloguePreflight(id)) {
      return res.status(409).json({ error: "Confirm the catalogue after preflight before submitting a count" });
    }
    const fileHash = sha256(req.body);
    let payload;
    try { payload = parseReviewed(req.body, snapshot, req.query.pilot === "1", fileHash, randomUUID(), scope); }
    catch (error) { return res.status(422).json({ error: error.message }); }
    return enqueue(res, payload, fileHash);
  }));
  router.get("/:id", submit, wrap(async (req, res) => {
    const job = await getJob(req.params.id);
    return job ? res.json(displayJob(job)) : res.sendStatus(404);
  }));
  router.post("/:id/authorize-save", submit, read, wrap(async (req, res) => {
    const { confirmUnapproved, sourceSha256 } = req.body ?? {};
    if (confirmUnapproved !== true || !digest.test(sourceSha256 ?? "")) return res.sendStatus(400);
    if (!applyEnabled) return res.status(409).json({ error: "Stock count save is disabled for " + scope.branch });
    const previous = await getJob(req.params.id);
    if (previous?.payload.kind !== "count") return res.status(409).json({ error: "Catalogue and Prepare jobs are read-only" });
    if (previous?.phase === "apply" && previous.source_sha256 === sourceSha256) return res.json(displayJob(previous));
    if (requireFreshMorning) {
      const ready = previous?.payload.pilot === true
        ? (await db.query("SELECT 1 WHERE " + freshPilotSnapshot("$1", "$2", "$3"),
            [previous.payload.syncRunId, scope.event, scope.branch])).rowCount > 0
        : await hasFreshMorning();
      if (!ready) return res.status(409).json({ error: "A new applied " + scope.branch +
        " Morning sync after Store Close is required for normal counts; TEST needs today's applied snapshot" });
    }
    const result = await db.query(
      "UPDATE " + table + " SET phase='apply',status='queued',lease_id=NULL,lease_until=NULL,updated_at=now() " +
      "WHERE job_id=$1 AND source_sha256=$2 AND payload->>'kind'='count' AND phase='preview' AND status='previewed' RETURNING " + fields,
      [req.params.id, sourceSha256],
    );
    if (result.rowCount) return res.json(displayJob(result.rows[0]));
    const concurrentlyAuthorized = await getJob(req.params.id);
    if (concurrentlyAuthorized?.phase === "apply" && concurrentlyAuthorized.source_sha256 === sourceSha256) {
      return res.json(displayJob(concurrentlyAuthorized));
    }
    return res.status(409).json({ error: "The same " + scope.branch + " workbook must pass Preview before save" });
  }));
  router.post("/claim", receive, read, wrap(async (req, res) => {
    const allowApply = applyEnabled && req.body?.allowApply === true;
    const args = [allowApply, randomUUID()];
    let applyGate = "$1";
    if (requireFreshMorning) {
      args.push(allowApply && await hasFreshMorning(), scope.event, scope.branch);
      applyGate = "($1 AND (($3 AND COALESCE(payload->>'pilot','false')='false') OR " +
        "(payload->>'pilot'='true' AND " + freshPilotSnapshot("payload->>'syncRunId'", "$4", "$5") + ")))";
    }
    const result = await db.query(
      "WITH candidate AS (SELECT job_id FROM " + table +
      " WHERE (phase='preview' OR (payload->>'kind'='count' AND " + applyGate + ")) AND (status='queued' OR (phase='preview' AND status='leased' AND lease_until<now())) " + genericJob +
      " ORDER BY updated_at,job_id LIMIT 1 FOR UPDATE SKIP LOCKED) " +
      "UPDATE " + table + " AS j SET lease_id=$2,lease_until=now()+interval '10 minutes',status='leased',updated_at=now() " +
      "FROM candidate WHERE j.job_id=candidate.job_id RETURNING j.phase,j.lease_id,j.source_sha256,j.payload",
      args,
    );
    if (!result.rowCount) return res.status(204).end();
    const r = result.rows[0];
    const payload = r.payload.kind === "catalogue" ? { ...r.payload, kind: "count", purpose: "catalogue-preflight" } : r.payload;
    return res.json({ phase: r.phase, leaseId: r.lease_id, sourceSha256: r.source_sha256, job: payload });
  }));
  router.post("/:id/complete", receive, express.json({ limit: "1mb" }), wrap(async (req, res) => {
    const { leaseId, phase, sourceSha256, receipt } = req.body ?? {};
    if (!uuid.test(leaseId ?? "") || !["preview", "apply"].includes(phase)) return res.sendStatus(400);
    const job = await getJob(req.params.id);
    if (!job || job.lease_id !== leaseId || job.phase !== phase || job.source_sha256 !== sourceSha256) return res.sendStatus(409);
    let outcome;
    if (job.payload.kind === "prepare") {
      if (phase !== "preview" || receipt?.jobId !== job.job_id) return res.sendStatus(422);
      const snapshot = runPattern.test(receipt.syncRunId ?? "") ? await getSnapshot(receipt.syncRunId) : null;
      if (receipt.status === "snapshot_ready" && snapshot) outcome = "previewed";
      else if (receipt.status === "blocked") outcome = "blocked";
    } else {
      if (job.payload.kind === "catalogue" && phase !== "preview") return res.sendStatus(422);
      outcome = verifyCountReceipt(job, phase, receipt, scope);
    }
    if (!outcome) return res.status(422).json({ error: scope.branch + " receiver receipt does not match the job" });
    const result = await db.query(
      "UPDATE " + table + " SET status=$4," +
      "preview_receipt=CASE WHEN $3='preview' THEN $5::jsonb ELSE preview_receipt END," +
      "save_receipt=CASE WHEN $3='apply' THEN $5::jsonb ELSE save_receipt END,updated_at=now() " +
      "WHERE job_id=$1 AND lease_id=$2 AND phase=$3 AND status='leased' RETURNING " + fields,
      [job.job_id, leaseId, phase, outcome, JSON.stringify(receipt)],
    );
    if (result.rowCount) return res.json(displayJob(result.rows[0]));
    const same = await db.query("SELECT 1 FROM " + table + " WHERE job_id=$1 AND lease_id=$2 AND phase=$3 AND " +
      "(CASE WHEN $3='preview' THEN preview_receipt ELSE save_receipt END)=$4::jsonb",
    [job.job_id, leaseId, phase, JSON.stringify(receipt)]);
    if (!same.rowCount) return res.sendStatus(409);
    return res.json(displayJob(await getJob(job.job_id)));
  }));
  return router;
}

function createStockCount004Router({ db, config }) {
  return createStockCountBranchRouter({
    db, scope: makeScope("004"), table: "ingest.stock_count_jobs_004",
    submitKey: config.stockCount004JobSubmitKey, receiverKey: config.stockCount004JobReceiverKey,
    otherKeys: [config.stockCount005JobSubmitKey, config.stockCount005JobReceiverKey,
      config.stockCount005RetailUploadKey, config.stockCount004RetailUploadKey],
  });
}

function createStockCount001Router({ db, config }) {
  return createStockCountBranchRouter({
    db, scope: makeScope("001"), table: "ingest.stock_count_jobs_001",
    submitKey: config.stockCount001JobSubmitKey, receiverKey: config.stockCount001JobReceiverKey,
    otherKeys: [config.stockCount001RetailUploadKey, config.stockCount004JobSubmitKey, config.stockCount004JobReceiverKey,
      config.stockCount004RetailUploadKey, config.stockCount005JobSubmitKey, config.stockCount005JobReceiverKey,
      config.stockCount005RetailUploadKey, config.storeClose001SubmitKey, config.storeClose001ReceiverKey,
      config.storeClose004SubmitKey, config.storeClose004ReceiverKey, config.storeClose005SubmitKey, config.storeClose005ReceiverKey],
  });
}

const parseReviewed004 = (buffer, snapshot, pilot, sourceSha256, jobId) =>
  parseReviewed(buffer, snapshot, pilot, sourceSha256, jobId, makeScope("004"));

function createStockCount003Router({ db, config }) {
  const otherKeys = Object.entries(config)
    .filter(([name]) => /^(?:storeClose|stockCount)\d{3}.*Key$/.test(name) &&
      !["stockCount003JobSubmitKey", "stockCount003JobReceiverKey"].includes(name))
    .map(([, value]) => value);
  return createStockCountBranchRouter({
    db, scope: makeScope("003"), table: "ingest.stock_count_jobs_003",
    submitKey: config.stockCount003JobSubmitKey, receiverKey: config.stockCount003JobReceiverKey,
    otherKeys, applyEnabled: config.stockCount003ApplyEnabled === true, requireFreshMorning: true,
  });
}

function createStockCount005Router({ db, config }) {
  const otherKeys = Object.entries(config)
    .filter(([name]) => /^(?:storeClose|stockCount)\d{3}.*Key$/.test(name) &&
      !["stockCount005JobSubmitKey", "stockCount005JobReceiverKey"].includes(name))
    .map(([, value]) => value);
  return createStockCountBranchRouter({
    db, scope: makeScope("005"), table: "ingest.stock_count_jobs_005",
    submitKey: config.stockCount005JobSubmitKey, receiverKey: config.stockCount005JobReceiverKey,
    otherKeys, applyEnabled: true, requireFreshMorning: true, legacyQueue: true,
  });
}

module.exports = { createStockCount001Router, createStockCount003Router, createStockCount004Router, createStockCount005Router, parseReviewed004, formatWorkbook };
