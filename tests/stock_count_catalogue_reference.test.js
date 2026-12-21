"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const XLSX = require("xlsx");
const { lookupCatalogueReferences } = require("../apps/admin-api/src/services/stock-count-catalogue");

test("cross-branch approved categories require exact SKU, barcode, unit and effective category", () => {
  const source = (sku, barcode, unit, category, subtype, branch = "005") => ({
    product_code: sku, barcode, unit, category, subtype,
    branch_code: branch, source_sha256: "a".repeat(64), source_label: "approved fixture",
  });
  const record = (productCode, barcode, unit, category, name, reviewReasons = []) =>
    ({ productCode, barcode, unit, category, name, reviewReasons });
  const snapshot = { sync_run_id: "20", rows: [
    record("A", "01", "กล่อง", "เภสัช", "ปกติ ทดสอบ", ["category"]),
    record("B", "02", "ขวด", "สามัญ", "สามัญ ทดสอบ"),
    record("C", "03", "ชิ้น", "สามัญ", "สามัญ ทดสอบ"),
    record("D", "04", "แผง", "เภสัช", "เภสัช ทดสอบ", ["quantity"]),
    record("E", "05", "กล่อง", "ปกติ", "ปกติ ทดสอบ"),
  ] };
  const sourceRows = [
    source("A", "01", "กล่อง", "ปกติ", "ประเภทร่วม"),
    source("B", "02", "ขวด", "สามัญ", "ประเภทหนึ่ง"),
    source("B", "02", "ขวด", "สามัญ", "ประเภทสอง", "004"),
    source("C", "03", "กล่อง", "สามัญ", "ผิดหน่วย"),
    source("D", "04", "แผง", "เภสัช", "ยารอตรวจยอด"),
  ];
  const xlsx = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(xlsx, XLSX.utils.aoa_to_sheet([
    ["title"], ["headers"], [1, "E", "ชื่อ", "05", "กล่อง", 10, "จากใบแจก"],
  ]), "ปกติ");
  const archive = { category: "normal", row_count: 1, branch_code: "001", sync_run_id: "19",
    workbook_sha256: "b".repeat(64), workbook: XLSX.write(xlsx, { type: "buffer", bookType: "xlsx" }) };
  const result = lookupCatalogueReferences(snapshot, sourceRows, [archive]);
  assert.deepEqual(result.matched.map(row => [row.productCode, row.category, row.subtype]), [
    ["A", "ปกติ", "ประเภทร่วม"], ["E", "ปกติ", "จากใบแจก"],
  ]);
  assert.equal(result.conflicts[0].productCode, "B");
  assert.equal(result.conflicts[0].candidates.length, 2);
  assert.deepEqual(result.unmatched.map(row => row.productCode), ["C", "D"]);
});
