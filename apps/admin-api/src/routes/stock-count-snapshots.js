"use strict";

const express = require("express");
const { createHash, timingSafeEqual } = require("node:crypto");

const monthPattern = /^20[0-9]{2}-(0[1-9]|1[0-2])$/;
const timePattern = /^(20[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01]))T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,3})?(?:Z|\+07:00)$/;
const runIdPattern = /^[1-9][0-9]{0,17}$/;
const qtyPattern = /^-?(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,8})?$/;
const categories = ["สามัญ", "ปกติ", "เภสัช"];
const textLimits = { productCode: 50, barcode: 64, name: 250, unit: 80, category: 80, subtype: 160 };
const summaryFields = "sync_run_id::text, branch_code, warehouse_code, count_month, captured_at, received_at, payload_sha256, summary";
const sha256 = value => createHash("sha256").update(value).digest("hex");

function badInput(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function normalizedQuantity(value) {
  if (value === null) return null;
  if (typeof value !== "string" || !qtyPattern.test(value)) {
    badInput("Quantity must be a plain decimal string or null");
  }
  const decimal = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
  return decimal === "-0" ? "0" : decimal;
}

function parseRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)
      || typeof row.stockCode !== "string" || !row.stockCode.trim() || row.stockCode.length > 50) {
    badInput("Every source row must have a stock code");
  }
  const unknownMovementCount = row.unknownMovementCount ?? 0;
  if (!Number.isSafeInteger(unknownMovementCount) || unknownMovementCount < 0) {
    badInput("Invalid unknown movement count");
  }
  const fields = {};
  for (const [key, maxLength] of Object.entries(textLimits)) {
    const value = row[key];
    if (value != null && (typeof value !== "string" || value.length > maxLength)) {
      badInput("Invalid source field: " + key);
    }
    fields[key] = value?.trim() || null;
  }
  return {
    stockCode: row.stockCode.trim(), ...fields, quantity: normalizedQuantity(row.quantity),
    unknownMovementCount,
  };
}

function parseSnapshot(body, branchCode, machine) {
  if (!body || body.branchCode !== branchCode || body.warehouseCode !== "001"
      || body.source !== "ada_stock_card" || body.machine !== machine
      || body.instance !== "SQLEXPRESS" || body.database !== "AdaAcc") {
    badInput("Expected the authorized Ada Stock Card source for " + branchCode + "/001 Retail");
  }

  const { syncRunId, countMonth, capturedAt, sourceRowCount, rows } = body;
  if (typeof syncRunId !== "string" || !runIdPattern.test(syncRunId)
      || typeof countMonth !== "string" || !monthPattern.test(countMonth)) {
    badInput("A valid run ID and count month are required");
  }
  const timestampMatch = typeof capturedAt === "string" && capturedAt.match(timePattern);
  const timestamp = timestampMatch ? Date.parse(capturedAt) : NaN;
  if (!timestampMatch || !Number.isFinite(timestamp)
      || new Date(timestampMatch[1] + "T00:00:00Z").toISOString().slice(0, 10) !== timestampMatch[1]) {
    badInput("Include a valid capture time with its timezone");
  }
  if (!Array.isArray(rows) || rows.length > 20000 || sourceRowCount !== rows.length) {
    badInput("The source row count must match the submitted rows");
  }

  const stockCodes = new Set();
  const productBarcodes = new Set();
  const counts = Object.fromEntries(categories.map(category => [category, 0]));
  const summary = { sourceRowCount, includedCount: 0, excludedZeroCount: 0, negativeCount: 0, reviewCount: 0, categories: counts };
  const retained = [];
  const canonicalRows = [];
  for (const raw of rows) {
    const row = parseRow(raw);
    const code = row.stockCode.toUpperCase();
    if (stockCodes.has(code)) badInput("Duplicate source stock code");
    stockCodes.add(code);
    if (row.productCode && row.barcode) {
      const key = JSON.stringify([row.productCode.toUpperCase(), row.barcode]);
      if (productBarcodes.has(key)) badInput("Duplicate product code and barcode");
      productBarcodes.add(key);
    }
    canonicalRows.push(row);
    if (row.quantity === "0" && row.unknownMovementCount === 0) {
      summary.excludedZeroCount++;
      continue;
    }
    const reviewReasons = [];
    if (row.quantity === null || row.unknownMovementCount > 0) reviewReasons.push("quantity");
    if (!row.productCode || !row.barcode || !row.name || !row.unit) reviewReasons.push("product");
    const prefix = branchCode === "003" && row.name?.match(/^(สามัญ|ปกติ|เภสัช)\s+/u)?.[1];
    if (!categories.includes(row.category) || (prefix && prefix !== row.category)) reviewReasons.push("category");
    if (reviewReasons.length) summary.reviewCount++;
    else counts[row.category]++;
    if (row.quantity?.startsWith("-")) summary.negativeCount++;
    retained.push({ ...row, reviewReasons });
  }
  summary.includedCount = retained.length;
  const identity = {
    syncRunId, branchCode, warehouseCode: "001", countMonth,
    capturedAt: new Date(timestamp).toISOString(),
  };
  // Include rows excluded from printing in the digest, so a retry cannot silently
  // change even the zero rows. Sort by stable source key for order-independent replay.
  const byStockCode = (a, b) => a.stockCode < b.stockCode ? -1 : Number(a.stockCode > b.stockCode);
  const digest = sha256(JSON.stringify({ ...identity, rows: canonicalRows.sort(byStockCode) }));
  return { ...identity, summary, digest, rows: retained.sort(byStockCode) };
}

function createStockCountUploadRouter({ db, uploadKey, branchCode = "005", machine = "POSSRV" }) {
  const router = express.Router();
  const pin = typeof uploadKey === "string" && uploadKey.length >= 32 ? sha256(uploadKey) : null;
  router.post("/", (req, res, next) => {
    if (!pin) return res.status(503).json({ error: "Stock count upload is not configured" });
    const provided = req.get("X-Stock-Count-Upload-Key");
    if (!provided || !timingSafeEqual(Buffer.from(pin, "hex"), Buffer.from(sha256(provided), "hex"))) {
      return res.status(401).json({ error: "Invalid stock count upload credentials" });
    }
    if (!req.is("application/json")) return res.status(415).json({ error: "Expected JSON payload" });
    next();
  }, express.json({ limit: "5mb" }), async (req, res, next) => {
    try {
      const snapshot = parseSnapshot(req.body, branchCode, machine);
      const params = [snapshot.syncRunId, snapshot.branchCode, snapshot.warehouseCode];
      const inserted = await db.query(
        "INSERT INTO ingest.stock_count_snapshots " +
        "(sync_run_id, branch_code, warehouse_code, count_month, captured_at, payload_sha256, summary, rows) " +
        "SELECT run.sync_run_id, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb " +
        "FROM ingest.sync_runs run " +
        "WHERE run.sync_run_id = $1 AND run.branch_code = $2 AND run.source_name = 'adapos_sync' " +
        "AND run.sync_type = 'adapos_branch_' || $2::text AND run.status = 'success' AND run.apply_status = 'applied' AND run.finished_at <= $5 " +
        "AND $5 <= now() " +
        "ON CONFLICT (sync_run_id, branch_code, warehouse_code) DO NOTHING " +
        "RETURNING " + summaryFields,
        [...params, snapshot.countMonth, snapshot.capturedAt, snapshot.digest, JSON.stringify(snapshot.summary), JSON.stringify(snapshot.rows)],
      );
      if (inserted.rows.length) return res.status(201).json({ ...inserted.rows[0], replayed: false });
      const existing = await db.query(
        "SELECT " + summaryFields + " FROM ingest.stock_count_snapshots " +
        "WHERE sync_run_id = $1 AND branch_code = $2 AND warehouse_code = $3",
        params,
      );
      const saved = existing.rows[0];
      if (!saved) return res.status(409).json({ error: "An applied " + branchCode + " sync run is required before capturing stock" });
      if (saved.payload_sha256 !== snapshot.digest) {
        return res.status(409).json({ error: "This run already has a different " + branchCode + "/001 snapshot" });
      }
      return res.json({ ...saved, replayed: true });
    } catch (error) {
      return next(error);
    }
  });
  return router;
}

function createStockCountReadRouter({ db, requireAuthMiddleware, requireRoleMiddleware }) {
  const router = express.Router();
  router.use(requireAuthMiddleware, requireRoleMiddleware("admin"));
  router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
  router.get("/", async (_req, res, next) => {
    try {
      const result = await db.query(
        "SELECT " + summaryFields + " FROM ingest.stock_count_snapshots ORDER BY received_at DESC, sync_run_id DESC LIMIT 30",
      );
      res.json({ snapshots: result.rows });
    } catch (error) { next(error); }
  });
  router.get("/:runId", async (req, res, next) => {
    if (!runIdPattern.test(req.params.runId)) return res.status(400).json({ error: "Invalid run ID" });
    try {
      const result = await db.query(
        "SELECT " + summaryFields + ", rows FROM ingest.stock_count_snapshots " +
        "WHERE sync_run_id = $1 AND branch_code IN ('001','003','004','005') AND warehouse_code = '001'",
        [req.params.runId],
      );
      if (!result.rows[0]) return res.status(404).json({ error: "Stock count snapshot not found" });
      return res.json(result.rows[0]);
    } catch (error) { return next(error); }
  });
  return router;
}

module.exports = { createStockCountUploadRouter, createStockCountReadRouter };
