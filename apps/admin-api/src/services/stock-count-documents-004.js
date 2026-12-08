
"use strict";

const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const XLSX = require("xlsx");
const { PDFDocument, PageSizes, rgb } = require("pdf-lib");
const fontkit = require("@pdf-lib/fontkit");

const categories = { common: "สามัญ", normal: "ปกติ", pharmacy: "เภสัช" };
const headers = ["ลำดับ", "รหัส", "ชื่อสินค้า", "BARCODE", "หน่วย", "จำนวน", "ประเภท", "รวมนับช่องนี้", "นับ 1", "นับ 2", "นับ 3"];
const title = (category, id, branch = "004", capturedAt) =>
  "สาขา " + branch + " คลัง 001 Retail | " + category + " | ธันวาคม 2569 | " +
  (branch === "003" ? "ยอดระบบ ณ " + stamp({ captured_at: capturedAt }) : "รอบ " + id);
const compareThai = new Intl.Collator("th", { numeric: true });
const thaiFirst = text => /^[\u0e00-\u0e7f]/u.test(text) ? 0 : 1;
const sortName = row => row.name.replace(/^(สามัญ|ปกติ|เภสัช)\s+/u, "").trim();
const sortByType = (a, b) => compareThai.compare(a.subtype ?? "", b.subtype ?? "") ||
  thaiFirst(sortName(a)) - thaiFirst(sortName(b)) || compareThai.compare(sortName(a), sortName(b)) ||
  compareThai.compare(a.productCode, b.productCode);

function rowsFor(snapshot, label) {
  return snapshot.rows.filter(row => row.category === label && row.reviewReasons.length === 0).sort(sortByType)
    .map((row, i) => [
      i + 1, row.productCode, row.name, row.barcode, row.unit, Number(row.quantity), row.subtype ?? "", "", "", "", "",
    ]);
}

const columns = [24, 53, 191, 75, 31, 32, 56, 38, 19, 19, 19];
const rowsPerPage = 38;
const stamp = snapshot => new Intl.DateTimeFormat("th-TH", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Bangkok",
}).format(new Date(snapshot.captured_at));
const note = snapshot => "ยอดระบบอ่านจาก Ada คลัง 001 ณ " + stamp(snapshot) +
  (snapshot.branch_code === "003" ? "" : " | StockDay รอบ " + snapshot.sync_run_id);

function formatWorkbook(snapshot, onlyLabel) {
  const workbook = XLSX.utils.book_new();
  const labels = onlyLabel ? [onlyLabel] : Object.values(categories);
  workbook.Workbook = { Names: [] };
  for (const [i, label] of labels.entries()) {
    const rows = rowsFor(snapshot, label);
    const sheet = XLSX.utils.aoa_to_sheet([[title(label, snapshot.sync_run_id, snapshot.branch_code, snapshot.captured_at)], headers, ...rows]);
    sheet["!merges"] = [XLSX.utils.decode_range("A1:K1")];
    sheet["!cols"] = columns.map(column => ({ wpx: Math.floor(column * 1.30) }));
    XLSX.utils.book_append_sheet(workbook, sheet, label);
    workbook.Workbook.Names.push({ Name: "_xlnm.Print_Titles", Sheet: i, Ref: "'" + label + "'!$1:$2" });
  }
  if (!onlyLabel) {
    const review = snapshot.rows.filter(row => row.reviewReasons.length).map(row => [
      row.productCode, row.name, row.barcode, row.unit, row.quantity, row.category, row.reviewReasons.join(", "),
    ]);
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(
      [["รหัส", "ชื่อสินค้า", "BARCODE", "หน่วย", "จำนวน", "หมวด", "เหตุผลที่พัก"], ...review]
    ), "รอตรวจ");
  }
  const zip = XLSX.CFB.read(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }), { type: "buffer" });
  function edit(path, update) {
    const entry = XLSX.CFB.find(zip, path);
    entry.content = Buffer.from(update(Buffer.from(entry.content).toString("utf8")));
    entry.size = entry.content.length;
  }
  const border = style => "<border>" + ["left", "right", "top", "bottom"].map(edge =>
    "<" + edge + ' style="' + style + '"><color rgb="FF000000"/></' + edge + ">").join("") + "<diagonal/></border>";
  const xf = (color, id, font = 0) => '<xf numFmtId="0" fontId="' + font + '" fillId="' + color + '" borderId="' + id +
    '" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>';
  edit("/xl/styles.xml", xml => xml
    .replace(/<fonts.*?<\/fonts>/, '<fonts count="2"><font><sz val="12"/><name val="Sarabun"/></font>' +
      '<font><b/><sz val="12"/><name val="Sarabun"/></font></fonts>')
    .replace(/<fills.*?<\/fills>/, '<fills count="4"><fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFCDEAF3"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFBE0"/></patternFill></fill></fills>')
    .replace(/<borders.*?<\/borders>/, '<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>' +
      border("thin") + border("medium") + "</borders>")
    .replace(/<cellXfs.*?<\/cellXfs>/, '<cellXfs count="6">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      xf(2, 1, 1) + xf(0, 1) + xf(3, 2) + xf(2, 2, 1) + xf(3, 1) + "</cellXfs>"));
  for (const i of labels.keys()) {
    edit("/xl/worksheets/sheet" + (i + 1) + ".xml", xml => xml
      .replace("<worksheet ", "<worksheet ")
      .replace(/<dimension /, '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ')
      .replace(/<c r="([A-K])(\d+)"([^>]*?)(\/?)>/g, (_match, col, row, attrs, close) => {
        const style = Number(row) <= 2 ? (col === "H" ? 4 : 1) : col === "H" ? 3 : "IJK".includes(col) ? 5 : 2;
        return '<c r="' + col + row + '" s="' + style + '"' + attrs + close + ">";
      })
      .replace(/<row r="(\d+)">/g, (_match, row) => '<row r="' + row + '" ht="' + (Number(row) <= 2 ? 20 : 19.5) + '" customHeight="1">')
      .replace("</worksheet>", '<pageMargins left="0.28" right="0.28" top="0.30" bottom="0.32" header="0" footer="0.12"/>' +
        '<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>' +
        '</worksheet>'));
  }
  return XLSX.CFB.write(zip, { type: "buffer", fileType: "zip", compression: true });
}

const black = rgb(0.12, 0.17, 0.2);
const pale = rgb(0.80, 0.92, 0.95);
const countCell = rgb(1, 0.98, 0.88);

async function formatPdf(snapshot, label) {
  const workbookRows = rowsFor(snapshot, label);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(readFileSync(join(__dirname, "pjk-v1", "assets", "fonts", "THSarabunNew.ttf")));
  const pageCount = Math.max(1, Math.ceil(workbookRows.length / rowsPerPage));
  const width = columns.reduce((sum, col) => sum + col, 0);
  const [pageWidth, pageHeight] = PageSizes.A4;
  const x0 = (pageWidth - width) / 2;
  const rowHeight = 19.5;
  const graphemes = new Intl.Segmenter("th", { granularity: "grapheme" });

  function cellText(page, value, x, y, available, nominal = 10.5) {
    const text = String(value);
    if (!text) return;
    const size = Math.min(nominal, available / font.widthOfTextAtSize(text, 1));
    if (size >= 8 || font.widthOfTextAtSize(text, 8) <= available) {
      page.drawText(text, { x, y, size, font, color: black });
      return;
    }
    const parts = Array.from(graphemes.segment(text), part => part.segment);
    let split = 1;
    while (split < parts.length && font.widthOfTextAtSize(parts.slice(0, split + 1).join(""), 8) <= available) split++;
    const first = parts.slice(0, split).join("");
    const second = parts.slice(split).join("").trimStart();
    page.drawText(first, { x, y: y + 4, size: 8, font, color: black });
    page.drawText(second, { x, y: y - 4, size: Math.min(8, available / font.widthOfTextAtSize(second, 1)), font, color: black });
  }

  for (let i = 0; i < pageCount; i++) {
    const page = pdf.addPage(PageSizes.A4);
    const top = pageHeight - 25;
    page.drawRectangle({ x: x0, y: top - 23, width, height: 23, color: pale, borderColor: black, borderWidth: 0.45 });
    page.drawText(title(label, snapshot.sync_run_id, snapshot.branch_code, snapshot.captured_at), { x: x0 + 5, y: top - 16, size: 14, font, color: black });
    const pageRows = [headers, ...workbookRows.slice(i * rowsPerPage, (i + 1) * rowsPerPage)];
    pageRows.forEach((row, index) => {
      let x = x0;
      const y = top - 23 - (index + 1) * rowHeight;
      columns.forEach((column, col) => {
        page.drawRectangle({ x, y, width: column, height: rowHeight, borderWidth: col === 7 ? 1.4 : 0.35,
          borderColor: black, color: index === 0 ? pale : col >= 7 ? countCell : undefined });
        cellText(page, row[col], x + 2.5, y + 6.5, column - 5, index === 0 ? 10 : 10.5);
        x += column;
      });
    });
    if (i === pageCount - 1) page.drawText(note(snapshot), { x: x0, y: 20, size: 9, font, color: black });
    page.drawText((i + 1) + "/" + pageCount, { x: x0 + width - 25, y: 20, size: 9, font, color: black });
  }
  return Buffer.from(await pdf.save());
}

module.exports = { categories, title, formatWorkbook, formatPdf };
