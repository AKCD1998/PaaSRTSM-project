"use strict";

const express = require("express");
const { createHash } = require("node:crypto");
const XLSX = require("xlsx");
const { categories } = require("../services/stock-count-documents-004");
const { principal } = require("../auth/automation-read");

const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const runIdPattern = /^[1-9]\d{0,17}$/;
const shaPattern = /^[0-9a-f]{64}$/;
const cutoffPattern = /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/;
const table = "ingest.stock_count_issued_workbooks";
const manifest = "workbook_sha256 AS sha256, sync_run_id::text AS \"runId\", " +
  "branch_code AS branch, warehouse_code AS warehouse, category, edition, " +
  "captured_at AS cutoff, row_count AS rows, page_rows AS \"pageRows\"";
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);
const key = (sku, barcode) => JSON.stringify([sku, barcode]);
const validEdition = edition => edition === "full" || edition === "catchup";
const hasValue = cell => cell?.f || (cell?.v != null && cell.v !== "");

function validateWorkbook(bytes, snapshot, scope, category, edition, pageRows) {
  const book = XLSX.read(bytes, { type: "buffer", cellFormula: true, bookVBA: true, sheetRows: 3006 });
  const label = categories[category];
  const sheet = book.Sheets[label];
  const names = book.Workbook?.Names ?? [];
  const stamp = value => Math.floor(new Date(value).getTime() / 1000);
  const definedValue = name => names.find(record => record.Name === name && record.Sheet == null)?.Ref
    ?.match(/^"([^"]+)"$/)?.[1];
  const heading = sheet?.A1?.v;
  if (book.vbaraw || book.SheetNames.length !== 1 || typeof heading !== "string" ||
      heading.includes("[TEST]") || names.some(record => record.Name === "_SC_LAYOUT_TEST") ||
      !heading.includes("สาขา " + scope.branch) || !heading.includes("คลัง " + scope.warehouse + " Retail") ||
      heading.includes("เก็บตก") !== (edition === "catchup") ||
      definedValue("_SC_RUN") !== snapshot.sync_run_id ||
      stamp(definedValue("_SC_CUTOFF")) !== stamp(snapshot.captured_at)) {
    throw new Error("Issue workbook must identify the exact printed branch, category, edition and snapshot");
  }
  const eligible = new Map(snapshot.rows.filter(row => row.category === label && !row.reviewReasons.length)
    .map(row => [key(row.productCode, row.barcode), row]));
  const used = new Set();
  const last = XLSX.utils.decode_range(sheet["!fullref"] ?? sheet["!ref"]).e.r + 1;
  const total = pageRows.reduce((sum, count) => sum + count, 0);
  if (total < 1 || total > 3000 || last > total + 4 || (edition === "full" && total !== eligible.size)) {
    throw new Error("Printed page ranges do not match the workbook scope");
  }
  for (let i = 1; i <= total; i++) {
    const row = i + 2;
    const cells = Array.from("ABCDEFGHIJKL", column => sheet[column + row]);
    const [sequence, sku, name, barcode, unit, quantity, subtype] = cells;
    const pair = key(sku?.v, barcode?.v);
    const source = eligible.get(pair);
    if (sequence?.v !== i || !source || used.has(pair) || sku?.t !== "s" || barcode?.t !== "s" ||
        name?.v !== source.name || unit?.v !== source.unit || quantity?.t !== "n" ||
        Number(source.quantity) !== quantity.v ||
        (subtype && subtype.v != null && typeof subtype.v !== "string") ||
        (snapshot.catalogConfirmedAt && (subtype?.v || "") !== (source.subtype || "")) ||
        cells.slice(0, 7).some(cell => cell?.f || cell?.l) || cells.slice(7).some(hasValue)) {
      throw new Error("Printed workbook differs from the snapshot or contains count data at row " + row);
    }
    used.add(pair);
  }
  for (let row = total + 3; row <= last; row++) {
    if (Array.from("BCDEFGHIJKL").some(column => hasValue(sheet[column + row]))) {
      throw new Error("Unexpected product or count beyond the printed scope");
    }
  }
  return total;
}

function registerIssuedWorkbooks(router, { db, scope, authorize, snapshotForRun, hasCataloguePreflight }) {
  const scoped = [scope.branch, scope.warehouse];
  const authorizeRead = (req, res, next) =>
    req[principal]?.isAutomationRead ? next() : authorize(req, res, next);
  router.post("/issued-workbooks", authorize, express.raw({ type, limit: "4mb" }), wrap(async (req, res) => {
    const { runId, category, edition } = req.query;
    const pageHeader = req.get("X-Stock-Count-Page-Rows") || "";
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
    if (typeof runId !== "string" || !runIdPattern.test(runId) || typeof category !== "string" ||
        !Object.hasOwn(categories, category) || !validEdition(edition) ||
        !/^\d{1,3}(,\d{1,3}){0,149}$/.test(pageHeader)) {
      return res.status(400).json({ error: "Run, category, edition and printed page row counts are required" });
    }
    const pageRows = pageHeader.split(",").map(Number);
    if (pageRows.some(count => count < 1 || count > 100)) return res.sendStatus(400);
    const snapshot = await snapshotForRun(runId);
    if (!snapshot) return res.sendStatus(404);
    if (!snapshot.catalogConfirmedAt && hasCataloguePreflight && await hasCataloguePreflight(runId)) {
      return res.status(409).json({ error: "Confirm the catalogue after preflight before archiving the issued workbook" });
    }
    let rows;
    try {
      rows = validateWorkbook(req.body, snapshot, scope, category, edition, pageRows);
    } catch (error) {
      return res.status(422).json({ error: error.message });
    }
    const sha = createHash("sha256").update(req.body).digest("hex");
    const values = [...scoped, sha, runId, category, edition, snapshot.captured_at, rows, pageRows, req.body];
    const result = await db.query(
      `INSERT INTO ${table} (branch_code,warehouse_code,workbook_sha256,sync_run_id,category,edition,captured_at,
       row_count,page_rows,workbook) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT DO NOTHING RETURNING ${manifest}`, values,
    );
    if (result.rowCount) return res.status(201).json(result.rows[0]);
    const existing = (await db.query(
      `SELECT ${manifest} FROM ${table} WHERE branch_code=$1 AND warehouse_code=$2 AND workbook_sha256=$3`,
      [...scoped, sha],
    )).rows[0];
    if (existing.runId !== runId || existing.category !== category || existing.edition !== edition ||
        existing.pageRows.join(",") !== pageRows.join(",")) return res.sendStatus(409);
    return res.json(existing);
  }));

  router.get("/issued-workbooks", authorizeRead, wrap(async (req, res) => {
    const { category, edition, cutoff, pages, rows } = req.query;
    if (typeof category !== "string" || !Object.hasOwn(categories, category) || !validEdition(edition) ||
        typeof cutoff !== "string" || !cutoffPattern.test(cutoff) || !Number.isFinite(Date.parse(cutoff)) ||
        typeof pages !== "string" || !/^[1-9]\d{0,2}$/.test(pages) ||
        typeof rows !== "string" || !/^[1-9]\d{0,3}$/.test(rows)) return res.sendStatus(400);
    const result = await db.query(
      `SELECT ${manifest} FROM ${table} WHERE branch_code=$1 AND warehouse_code=$2
       AND category=$3 AND edition=$4 AND captured_at >= $5::timestamptz
       AND captured_at < $5::timestamptz + interval '1 second'
       AND cardinality(page_rows)=$6 AND row_count=$7 LIMIT 2`,
      [...scoped, category, edition, cutoff, Number(pages), Number(rows)],
    );
    if (result.rows.length > 1) return res.status(409).json({ error: "Multiple issued versions match the printed scope" });
    return result.rows.length ? res.json(result.rows[0]) : res.sendStatus(404);
  }));

  router.get("/issued-workbooks/:sha", authorizeRead, wrap(async (req, res) => {
    const { sha } = req.params;
    if (!shaPattern.test(sha)) return res.sendStatus(400);
    const result = await db.query(
      `SELECT workbook FROM ${table} WHERE branch_code=$1 AND warehouse_code=$2 AND workbook_sha256=$3`,
      [...scoped, sha],
    );
    if (!result.rowCount) return res.sendStatus(404);
    return res.type(type).attachment(`stock-count-${scope.branch}-${sha}.xlsx`).send(result.rows[0].workbook);
  }));
}

module.exports = { registerIssuedWorkbooks };
