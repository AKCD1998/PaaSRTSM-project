"use strict";

// Existing StockDay admin-web data reads. New handlers must be reviewed before
// adding them here. A general GET grant would also admit session and ticket APIs.
const reads = {
  inventory: [
    "/api/branches", "/api/products/search", "/api/admin/stock-day",
    "/api/admin/products/:code/summary", "/api/admin/branch-stock", "/api/branch-stock",
    "/api/branch-stock/history", "/api/branch-stock/inventory-value", "/api/branch-stock/export.xlsx",
    "/api/admin/stock-recommendations", "/api/admin/stock-recommendations/by-product",
    "/api/admin/stock-recommendations/summary", "/api/admin/stock-recommendations/priority-index",
    "/api/admin/stock-recommendations/:branch/:code", "/api/stock-check", "/api/stock-lots/review-queue",
    "/api/stock-lots/products/:code", "/api/stock-lots/events/:uuid", "/api/stock-lots/events/:uuid/reviews",
    "/admin/shopee004/stock-exceptions", "/admin/shopee004/stock-reconciliation",
    ...["stock-count-jobs", "stock-count-jobs-001", "stock-count-jobs-003", "stock-count-jobs-004", "stock-count-jobs-005"]
      .flatMap(router => [`/api/${router}/issued-workbooks`, `/api/${router}/issued-workbooks/:digest`]),
  ],
  sales: [
    "/api/focus-products", "/api/admin/focus-products", "/api/admin/sales-targets",
    "/api/admin/sales-targets/progress", "/api/admin/branch-staff", "/api/member-registration-targets",
    "/api/admin/branch-sales-summary", "/api/admin/branch-product-sales", "/api/admin/branch-product-sales/:code/bills",
    "/api/admin/sales-sync-coverage", "/api/admin/movement-transactions", "/api/admin/movement-documents",
    "/api/admin/movement-documents/:code/items", "/api/admin/product-movement-options", "/api/admin/product-movement-groups",
  ],
  ordering: [
    "/api/admin/pending-receipts", "/api/admin/approved-receipts", "/api/admin/supplier-logos",
    "/api/admin/order-requests", "/api/order-requests/:number", "/api/stock-requests/mine",
    "/api/stock-requests/incoming", "/api/stock-requests/incoming/:request", "/api/stock-requests/:request",
    "/api/stock-requests/:request/events", "/api/stock-requests/:request/document", "/api/stock-requests/:request/fulfillment",
  ],
  catalog: [
    "/api/admin/review-queue", "/api/admin/categories", "/api/admin/taxonomy-match-report",
    "/api/admin/taxonomy-match-preview", "/api/admin/taxonomy-review", "/api/products/taxonomy",
    "/api/products/taxonomy/stats", "/api/admin/products/:code/ingredient-supervision", "/api/admin/ingredients",
    "/api/admin/ingredient-dictionary/ingredients", "/api/admin/ingredient-dictionary/ingredients/:number",
    "/api/admin/ingredient-dictionary/drug-classes", "/api/admin/ingredient-dictionary/indications",
    "/api/admin/ingredient-dictionary/categories", "/api/admin/ingredient-dictionary/matched-products",
    "/api/admin/ingredient-dictionary/potential-discoveries",
  ],
  customers: [
    "/api/admin/sccrm-members", "/api/admin/sccrm-members/ada-links", "/api/admin/sccrm-members/:uuid/ada-links",
    "/api/admin/sccrm-members/:uuid/purchase-history", "/api/admin/sccrm-members/:uuid/sync-status",
    "/api/customer-preorders/product-suggestions", "/api/customer-preorders/unread-count",
    "/api/customer-preorders/cases", "/api/customer-preorders/cases/:preorder",
    "/api/customer-preorders/cases/:preorder/items/:number/receipt-candidates",
    "/api/customer-preorders/cases/:preorder/items/:number/transfer-candidates",
    "/api/customer-preorders/attachments/:uuid/download-url",
  ],
  documents: [
    "/api/admin/ky9-documents/archive/batches", "/api/admin/ky9-documents/archive/rows",
    "/api/admin/ky9-documents/archive/rows/:digest", "/api/admin/ky9-documents/archive/handoff",
    "/api/admin/ky9-documents/:month", "/api/admin/ky9-documents/:month/events",
    "/api/admin/report-print-register", "/api/admin/report-print-register/:uuid", "/api/admin/pjk-documents",
    "/api/admin/pjk-documents/monthly/:month/pdf", "/api/admin/pjk-documents/:code/pdf",
  ],
  operations: [
    "/api/admin/sync-status", "/api/sync/nightly-log", "/api/sync/hourly-log",
    "/api/app-center", "/api/admin/pos-devices",
  ],
};
const parameter = {
  code: "[A-Za-z0-9_.-]{1,200}", number: "[0-9]{1,18}", branch: "[0-9]{3}",
  uuid: "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}",
  month: "20[0-9]{2}-(?:0[1-9]|1[0-2])", digest: "[a-f0-9]{64}",
  preorder: "PRE-[0-9]{8}-[0-9]{3}-[0-9]{4}", request: "SRQ-[0-9]{8}-[0-9]{3}-[0-9]{6,}(?:-[0-9]{3})?",
};
const discovery = "/api/automation/read-catalog";
const routes = Object.entries(reads).flatMap(([area, paths]) => paths.map(path => ({ area, method: "GET", path })));
routes.push({ area: "sales", method: "POST", path: "/api/admin/product-movement-trace" }); // Query-only report.
routes.push({ area: "catalog", method: "POST", path: "/api/admin/ingredient-dictionary/synonyms/check-bulk" });
const matchers = routes.map(route => ({
  route, pattern: new RegExp("^" + route.path.split("/").map(part =>
    part.startsWith(":") ? parameter[part.slice(1)] : part.replaceAll(".", "\\.")).join("/") + "$"),
}));
function matchRead(method, path) {
  if (path.split("/").some(part => part === "." || part === "..")) return null;
  if (method === "GET" && path === discovery) return { method, path, area: null };
  return matchers.find(({ route, pattern }) => route.method === method && pattern.test(path))?.route || null;
}
module.exports = { areas: Object.keys(reads), routes, matchRead, discovery };
