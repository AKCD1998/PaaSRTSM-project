"use strict";

const XLSX = require("xlsx");
const { categories } = require("./stock-count-documents-004");

const categoryLabel = row =>
  row.name?.trimStart().match(/^(สามัญ|ปกติ|เภสัช)(?=\s|$)/u)?.[1] || row.category;
const key = (productCode, barcode, unit, category) =>
  JSON.stringify([productCode, barcode, unit, category]);

function lookupCatalogueReferences(snapshot, imported, archives) {
  const references = new Map();
  function add(productCode, barcode, unit, category, subtype, source) {
    if (![productCode, barcode, unit, subtype].every(value => typeof value === "string" && value.trim()) ||
        !Object.values(categories).includes(category) || subtype.trim().length > 160) return;
    const identity = key(productCode, barcode, unit, category);
    const values = references.get(identity) || new Map();
    const label = subtype.trim();
    const sources = values.get(label) || new Map();
    sources.set(JSON.stringify(source), source);
    values.set(label, sources);
    references.set(identity, values);
  }
  for (const row of imported) {
    add(row.product_code, row.barcode, row.unit, row.category, row.subtype,
      { branch: row.branch_code, sha256: row.source_sha256, label: row.source_label });
  }
  for (const archive of archives) {
    const label = categories[archive.category];
    const book = XLSX.read(archive.workbook, { type: "buffer", sheetRows: 3006 });
    const sheet = book.Sheets[label];
    if (!sheet) throw new Error("An archived issued workbook has no matching category");
    for (let i = 3; i < archive.row_count + 3; i++) {
      add(sheet["B" + i]?.v, sheet["D" + i]?.v, sheet["E" + i]?.v, label, sheet["G" + i]?.v,
        { branch: archive.branch_code, sha256: archive.workbook_sha256, runId: archive.sync_run_id });
    }
  }
  const matched = [], conflicts = [], unmatched = [];
  for (const row of snapshot.rows) {
    const category = categoryLabel(row);
    const identity = { productCode: row.productCode, barcode: row.barcode, unit: row.unit, category };
    const values = references.get(key(row.productCode, row.barcode, row.unit, category));
    if (row.reviewReasons.some(reason => reason !== "category") || !values?.size) {
      unmatched.push(identity);
      continue;
    }
    const candidates = [...values].map(([subtype, sources]) => ({ subtype, sources: [...sources.values()] }));
    if (candidates.length === 1) matched.push({ ...identity, ...candidates[0] });
    else conflicts.push({ ...identity, candidates });
  }
  return { syncRunId: snapshot.sync_run_id, matched, conflicts, unmatched };
}

module.exports = { lookupCatalogueReferences };
