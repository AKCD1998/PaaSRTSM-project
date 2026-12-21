"use strict";

const express = require("express");
const { randomUUID, timingSafeEqual } = require("node:crypto");

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields = "job_id, business_date::text, phase, status, lease_until, preview_receipt, apply_receipt, prior_apply_receipts, updated_at";
const readJson = express.json({ limit: "512kb" });
const operations = ["salesStock", "receiptSummary", "backup"];
const evidence = ["warehouse", "stockCard", "saleStatus", "receiptSummary", "backup"];
const safeApplyBlocks = ["processor_disabled", "processor_unverified", "business_date_changed",
  "register_uploads_not_ready", "no_pending_receipts", "shifts_open", "documents_need_review",
  "backup_space_insufficient", "backup_failed_before_posting"];

function validDate(value) {
  if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function matchesKey(actual, expected) {
  const a = Buffer.from(actual || "");
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function publicJob(row, branchCode) {
  const expiredApply = row.phase === "apply" && row.status === "leased" && new Date(row.lease_until).getTime() <= Date.now();
  const completedWithHeldBills = row.status === "completed" && row.apply_receipt?.registerBillsSkipped > 0;
  return {
    ...(completedWithHeldBills ? { completionScope: "ready_bills_only" } : {}),
    jobId: row.job_id, branchCode, businessDate: row.business_date,
    phase: row.phase, status: expiredApply ? "needs_review" : row.status,
    preview: row.preview_receipt, result: row.apply_receipt, priorApplyReceipts: row.prior_apply_receipts, updatedAt: row.updated_at,
  };
}

const documentNumberPattern = /^[A-Za-z0-9_.\/-]{1,40}$/;
const documentTypePattern = /^[A-Za-z0-9]{1,3}$/;
const reviewReasons = [
  "unsupported_document", "separate_tax_document", "partially_posted", "unverified_settings",
  "unknown_customer", "customer_fields_differ", "duplicate_document", "no_effective_sale_line",
  "unsupported_sale_line", "invalid_stock_item", "invalid_set_components", "existing_posting",
];

function normalizeBillScope(scope) {
  const groups = {
    ready: ["eligible"],
    waiting: ["shift_open", "upload_pending"],
    review: reviewReasons,
  };
  if (!scope || Object.keys(groups).some(group => !Array.isArray(scope[group]))) return null;
  const seen = new Set();
  const cleaned = {};
  for (const [group, reasons] of Object.entries(groups)) {
    cleaned[group] = [];
    for (const row of scope[group]) {
      if (!row || typeof row.documentNumber !== "string" || !documentNumberPattern.test(row.documentNumber) ||
          typeof row.documentType !== "string" || !documentTypePattern.test(row.documentType) ||
          !reasons.includes(row.reason)) return null;
      const key = JSON.stringify([row.documentNumber, row.documentType]);
      if (seen.has(key)) return null;
      seen.add(key);
      cleaned[group].push({ documentNumber: row.documentNumber, documentType: row.documentType, reason: row.reason });
    }
  }
  return cleaned;
}

function normalizePostedDocuments(documents, counts) {
  if (!Array.isArray(documents) || documents.length !== counts.bills) return null;
  const seen = new Set();
  const cleaned = [];
  let reportedCards = 0;
  for (const row of documents) {
    if (!row || typeof row.documentNumber !== "string" || !documentNumberPattern.test(row.documentNumber) ||
        !["1", "9"].includes(row.documentType) || typeof row.total !== "string" || !/^-?\d{1,17}\.\d{2}$/.test(row.total) ||
        !Number.isSafeInteger(row.cardRows) || row.cardRows < 0 || seen.has(row.documentNumber)) return null;
    seen.add(row.documentNumber);
    reportedCards += row.cardRows;
    cleaned.push({ documentNumber: row.documentNumber, documentType: row.documentType,
      total: row.total, cardRows: row.cardRows });
  }
  return reportedCards === counts.cardRows ? cleaned : null;
}

function describeBillScope(billScope) {
  return billScope ? {
    billScope,
    billCounts: Object.fromEntries(Object.entries(billScope).map(([group, rows]) => [group, rows.length])),
    waitingByReason: {
      shift_open: billScope.waiting.filter(row => row.reason === "shift_open").length,
      upload_pending: billScope.waiting.filter(row => row.reason === "upload_pending").length,
    },
  } : {};
}

function normalizedReceipt(receipt, phase) {
  const capacity = receipt?.backupCapacity;
  if (capacity !== undefined && (!capacity || typeof capacity.folder !== "string" ||
      !/^[A-Za-z]:\\.+/.test(capacity.folder) || capacity.folder.length > 260 ||
      !["databaseBytes", "freeBytes", "requiredBytes"].every(key =>
        Number.isSafeInteger(capacity[key]) && capacity[key] >= 0) ||
      capacity.databaseBytes < 1 || capacity.requiredBytes < capacity.databaseBytes ||
      typeof capacity.ready !== "boolean" ||
      (capacity.ready && capacity.freeBytes < capacity.requiredBytes) ||
      !Number.isFinite(Date.parse(capacity.checkedAt)))) return null;
  const capacityFields = capacity === undefined ? {} : { backupCapacity: {
    folder: capacity.folder, databaseBytes: capacity.databaseBytes, freeBytes: capacity.freeBytes,
    requiredBytes: capacity.requiredBytes, checkedAt: capacity.checkedAt, ready: capacity.ready,
  } };
  if (receipt?.status === "blocked" &&
      (phase === "preview" ? receipt.reason === "preview_unavailable" : safeApplyBlocks.includes(receipt.reason))) {
    const billScope = Object.hasOwn(receipt, "billScope") ? normalizeBillScope(receipt.billScope) : undefined;
    if (billScope === null || (receipt.reason === "documents_need_review" && !billScope?.review.length)) return null;
    if (["backup_space_insufficient", "backup_failed_before_posting"].includes(receipt.reason) && !capacity) return null;
    return { status: "blocked", reason: receipt.reason, ...describeBillScope(billScope), ...capacityFields };
  }
  if (phase === "preview" && receipt?.status === "previewed") {
    const counts = ["activeDocuments", "markedDocuments", "unmarkedDocuments", "bufferedDocuments",
      "registerBillsAwaitingUpload", "registerBillsNotReady"];
    if (Object.hasOwn(receipt, "registerBillsOpenShift")) counts.push("registerBillsOpenShift");
    if (Object.hasOwn(receipt, "openRegisterCount")) counts.push("openRegisterCount");
    if (!counts.every(key => Number.isSafeInteger(receipt[key]) && receipt[key] >= 0) ||
        receipt.markedDocuments + receipt.unmarkedDocuments !== receipt.activeDocuments ||
        receipt.registerBillsNotReady > receipt.registerBillsAwaitingUpload ||
        receipt.registerBillsOpenShift > receipt.registerBillsNotReady ||
        typeof receipt.processorConfigured !== "boolean") return null;
    const billScope = Object.hasOwn(receipt, "billScope") ? normalizeBillScope(receipt.billScope) : undefined;
    if (billScope === null) return null;
    return {
      status: "previewed", processorConfigured: receipt.processorConfigured,
      ...Object.fromEntries(counts.map(key => [key, receipt[key]])), ...describeBillScope(billScope), ...capacityFields,
    };
  }
  if (phase === "apply" && receipt?.status === "needs_review" &&
      /^[a-z][a-z0-9_]{1,63}$/.test(receipt.reason || "")) {
    return { status: "needs_review", reason: receipt.reason };
  }
  if (phase === "apply" && receipt?.status === "completed") {
    const counts = ["bills", "cardRows", "warehouseSkus"];
    const documents = Object.hasOwn(receipt, "postedDocuments")
      ? normalizePostedDocuments(receipt.postedDocuments, receipt.counts ?? {}) : undefined;
    if (documents === null) return null;
    const hasSkippedCount = Object.hasOwn(receipt, "registerBillsSkipped");
    if (hasSkippedCount && (!Number.isSafeInteger(receipt.registerBillsSkipped) || receipt.registerBillsSkipped < 0)) return null;
    if (hasSkippedCount && counts.every(key => receipt.counts?.[key] === 0) &&
        receipt.operations?.salesStock === "no_eligible_bills" &&
        receipt.operations?.receiptSummary === "no_eligible_bills" &&
        receipt.operations?.backup === true && receipt.evidence?.backup === true &&
        receipt.evidence?.noEligibleBills === true && Number.isSafeInteger(receipt.backupSetId) && receipt.backupSetId > 0) {
      return {
        status: "completed", backupSetId: receipt.backupSetId, registerBillsSkipped: receipt.registerBillsSkipped,
        operations: { salesStock: "no_eligible_bills", receiptSummary: "no_eligible_bills", backup: true },
        evidence: { backup: true, noEligibleBills: true },
        counts: { bills: 0, cardRows: 0, warehouseSkus: 0 },
        ...(documents ? { postedDocuments: documents } : {}),
      };
    }
    if (!operations.every(key => receipt.operations?.[key] === true) ||
        !evidence.every(key => receipt.evidence?.[key] === true) ||
        !counts.every(key => Number.isSafeInteger(receipt.counts?.[key]) && receipt.counts[key] > 0) ||
        !Number.isSafeInteger(receipt.backupSetId) || receipt.backupSetId <= 0) return null;
    return {
      status: "completed", backupSetId: receipt.backupSetId,
      ...(hasSkippedCount ? { registerBillsSkipped: receipt.registerBillsSkipped } : {}),
      operations: Object.fromEntries(operations.map(key => [key, true])),
      evidence: Object.fromEntries(evidence.map(key => [key, true])),
      counts: Object.fromEntries(counts.map(key => [key, receipt.counts[key]])),
      ...(documents ? { postedDocuments: documents } : {}),
    };
  }
  return null;
}

function createStoreCloseRouter({ db, branchCode, jobsTable, submitKey, receiverKey, enabled, applyEnabled }) {
  const router = express.Router();
  const showJob = row => publicJob(row, branchCode);
  const authorize = key => (req, res, next) => {
    if (!enabled) return res.status(503).json({ error: "Store-close queue disabled" });
    if (!matchesKey(req.get("X-Store-Close-Key"), key)) {
      return res.status(401).json({ error: "Invalid store-close key" });
    }
    next();
  };
  const submit = authorize(submitKey);
  const receiver = authorize(receiverKey);
  const send = handler => (req, res, next) => handler(req, res).catch(next);

  router.param("id", (req, res, next, value) => {
    if (!uuid.test(value)) return res.status(400).json({ error: "Invalid job ID" });
    next();
  });

  router.post("/", submit, readJson, send(async (req, res) => {
    const { branchCode: requestedBranch, businessDate } = req.body || {};
    if (requestedBranch !== branchCode || !validDate(businessDate)) {
      return res.status(400).json({ error: `Use branch ${branchCode} and a valid YYYY-MM-DD business date` });
    }
    if (Object.keys(req.body).some(key => !["branchCode", "businessDate"].includes(key))) {
      return res.status(400).json({ error: "Unexpected store-close request field" });
    }
    const added = await db.query(
      `INSERT INTO ${jobsTable} (job_id, business_date) VALUES ($1, $2)
       ON CONFLICT (business_date) DO NOTHING RETURNING ${fields}`,
      [randomUUID(), businessDate],
    );
    if (added.rowCount) return res.status(201).json(showJob(added.rows[0]));
    const existing = await db.query(`SELECT ${fields} FROM ${jobsTable} WHERE business_date=$1`, [businessDate]);
    return res.json(showJob(existing.rows[0]));
  }));

  if (["001", "003"].includes(branchCode)) {
    router.get("/readiness", receiver, send(async (_req, res) => {
      await db.query('SELECT job_id FROM ' + jobsTable + ' LIMIT 0');
      res.json({ branchCode, applyEnabled, requireClosedShifts: false });
    }));
  }

  router.get("/:id", submit, send(async (req, res) => {
    const found = await db.query(`SELECT ${fields} FROM ${jobsTable} WHERE job_id=$1`, [req.params.id]);
    if (!found.rowCount) return res.sendStatus(404);
    return res.json(showJob(found.rows[0]));
  }));

  router.post("/:id/recheck", submit, send(async (req, res) => {
    const requeued = await db.query(
      `UPDATE ${jobsTable} SET phase='preview', status='queued', lease_id=NULL, lease_until=NULL,
         prior_apply_receipts=CASE WHEN status='completed' THEN prior_apply_receipts ||
           jsonb_build_array(jsonb_build_object('completedAt', updated_at, 'receipt', apply_receipt))
           ELSE prior_apply_receipts END,
         preview_receipt=NULL, apply_receipt=NULL, updated_at=now()
       WHERE job_id=$1 AND ((phase='preview' AND status IN ('blocked','previewed'))
         OR (phase='apply' AND status='blocked' AND apply_receipt->>'reason'=ANY($2::text[]))
         OR (phase='apply' AND status='completed' AND (apply_receipt->>'registerBillsSkipped')::numeric>0
             AND business_date=(now() AT TIME ZONE 'Asia/Bangkok')::date))
       RETURNING ${fields}`,
      [req.params.id, safeApplyBlocks],
    );
    if (!requeued.rowCount) return res.status(409).json({ error: "Cannot recheck a job with a possible write outcome" });
    return res.json(showJob(requeued.rows[0]));
  }));

  router.post("/:id/authorize", submit, readJson, send(async (req, res) => {
    if (!applyEnabled) return res.status(409).json({ error: "Store-close execution disabled" });
    if (req.body?.confirm !== true || (req.body.requireBackupCapacity !== undefined &&
        typeof req.body.requireBackupCapacity !== "boolean")) return res.status(400).json({ error: "Explicit confirmation is required" });
    const queued = await db.query(
      `UPDATE ${jobsTable}
       SET phase='apply', status='queued', lease_id=NULL, lease_until=NULL, updated_at=now()
       WHERE job_id=$1 AND phase='preview' AND status='previewed'
         AND preview_receipt->'processorConfigured'='true'::jsonb
         AND preview_receipt->'bufferedDocuments'='0'::jsonb
         AND COALESCE(preview_receipt->'backupCapacity'->'ready','true'::jsonb)='true'::jsonb
         AND (NOT $2::boolean OR preview_receipt->'backupCapacity'->'ready'='true'::jsonb)
         AND COALESCE(jsonb_array_length(preview_receipt->'billScope'->'review'),0)=0
         AND (preview_receipt->'registerBillsNotReady'=preview_receipt->'registerBillsOpenShift'
              OR (NOT (preview_receipt ? 'registerBillsOpenShift') AND preview_receipt->'registerBillsNotReady'='0'::jsonb
                AND ((preview_receipt->>'unmarkedDocuments')::numeric +
                     (preview_receipt->>'registerBillsAwaitingUpload')::numeric)>0))
         AND business_date=(now() AT TIME ZONE 'Asia/Bangkok')::date RETURNING ${fields}`,
      [req.params.id, req.body.requireBackupCapacity === true],
    );
    if (queued.rowCount) return res.json(showJob(queued.rows[0]));
    const existing = await db.query(
      `SELECT ${fields} FROM ${jobsTable} WHERE job_id=$1 AND phase='apply'`, [req.params.id],
    );
    if (existing.rowCount) return res.json(showJob(existing.rows[0]));
    const preview = await db.query(`SELECT preview_receipt FROM ${jobsTable} WHERE job_id=$1 AND phase='preview'`, [req.params.id]);
    const capacity = preview.rows[0]?.preview_receipt?.backupCapacity;
    if (capacity?.ready === false || (req.body.requireBackupCapacity === true && capacity?.ready !== true)) {
      return res.status(409).json({ error: "Backup capacity must be confirmed before Apply", backupCapacity: capacity ?? null });
    }
    return res.status(409).json({ error: "Today's preview must confirm the processor and explain any held register uploads" });
  }));

  router.post("/claim", receiver, readJson, send(async (req, res) => {
    const lease = randomUUID();
    const claimed = await db.query(
      `WITH candidate AS (
         SELECT job_id FROM ${jobsTable}
         WHERE (phase='preview' AND (status='queued' OR (status='leased' AND lease_until<now())))
           OR ($1 AND phase='apply' AND status='queued'
               AND business_date=(now() AT TIME ZONE 'Asia/Bangkok')::date)
         ORDER BY created_at, job_id LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       UPDATE ${jobsTable} AS jobs
       SET status='leased', lease_id=$2,
           lease_until=now()+CASE WHEN jobs.phase='preview' THEN interval '2 minutes' ELSE interval '30 minutes' END,
           updated_at=now()
       FROM candidate WHERE jobs.job_id=candidate.job_id
       RETURNING jobs.job_id, jobs.business_date::text, jobs.phase`,
      [applyEnabled && req.body?.allowApply === true, lease],
    );
    if (!claimed.rowCount) return res.status(204).end();
    const row = claimed.rows[0];
    return res.json({ jobId: row.job_id, branchCode, businessDate: row.business_date, phase: row.phase, leaseId: lease });
  }));

  router.post("/:id/complete", receiver, readJson, send(async (req, res) => {
    const { leaseId, phase, businessDate, branchCode: reportedBranch, receipt } = req.body || {};
    if (typeof leaseId !== "string" || !uuid.test(leaseId) || reportedBranch !== branchCode ||
        !validDate(businessDate) || !["preview", "apply"].includes(phase)) {
      return res.status(400).json({ error: "Invalid job or lease identity" });
    }
    if (["001", "003", "004"].includes(branchCode) && phase === "preview" && receipt?.status === "previewed" &&
        (!Object.hasOwn(receipt, "registerBillsOpenShift") ||
          (["001", "003"].includes(branchCode) && !Object.hasOwn(receipt, "openRegisterCount")) ||
          (!applyEnabled && receipt.processorConfigured === true))) {
      return res.status(422).json({ error: "Branch " + branchCode + " preview does not match the configured receiver" });
    }
    if (["001", "003"].includes(branchCode) && phase === "apply" && receipt?.status === "completed" &&
        !Object.hasOwn(receipt, "registerBillsSkipped")) {
      return res.status(422).json({ error: "Branch " + branchCode + " Apply must report the number of skipped bills" });
    }
    const verified = normalizedReceipt(receipt, phase);
    if (!verified) return res.status(422).json({ error: "Incomplete store-close receipt" });
    const body = JSON.stringify(verified);
    const updated = await db.query(
      `UPDATE ${jobsTable}
       SET status=$5, updated_at=now(),
         preview_receipt=CASE WHEN $3='preview' THEN $6::jsonb ELSE preview_receipt END,
         apply_receipt=CASE WHEN $3='apply' THEN $6::jsonb ELSE apply_receipt END
       WHERE job_id=$1 AND lease_id=$2 AND phase=$3 AND business_date=$4 AND status='leased'
         AND ($3='apply' OR lease_until>now()) RETURNING ${fields}`,
      [req.params.id, leaseId, phase, businessDate, verified.status, body],
    );
    if (updated.rowCount) return res.json(showJob(updated.rows[0]));
    const existing = await db.query(
      `SELECT ${fields} FROM ${jobsTable} WHERE job_id=$1 AND lease_id=$2 AND business_date=$4
         AND (CASE WHEN $3='preview' THEN preview_receipt ELSE apply_receipt END)=$5::jsonb`,
      [req.params.id, leaseId, phase, businessDate, body],
    );
    if (existing.rowCount) return res.json(showJob(existing.rows[0]));
    return res.status(409).json({ error: "Job no longer belongs to this lease" });
  }));

  return router;
}

function createStoreClose005Router({ config, db }) {
  const dedicatedSubmitKey = config.storeClose005SubmitKey || "";
  const dedicatedReceiverKey = config.storeClose005ReceiverKey || "";
  const existingSubmitKey = config.stockCount005JobSubmitKey || "";
  const existingReceiverKey = config.stockCount005JobReceiverKey || "";
  const hasDedicatedKeys = Boolean(dedicatedSubmitKey || dedicatedReceiverKey);
  // Preserve the previously provisioned 005 Preview credentials.
  const submitKey = hasDedicatedKeys ? dedicatedSubmitKey : existingSubmitKey;
  const receiverKey = hasDedicatedKeys ? dedicatedReceiverKey : existingReceiverKey;
  const enabled = submitKey.length >= 32 && receiverKey.length >= 32 && submitKey !== receiverKey;
  const applyEnabled = enabled && hasDedicatedKeys && config.storeClose005ApplyEnabled === true &&
    ![existingSubmitKey, existingReceiverKey].includes(submitKey) &&
    ![existingSubmitKey, existingReceiverKey].includes(receiverKey);
  return createStoreCloseRouter({
    db, branchCode: "005", jobsTable: "ingest.store_close_jobs_005",
    submitKey, receiverKey, enabled, applyEnabled,
  });
}

function createStoreClose004Router({ config, db }) {
  const submitKey = config.storeClose004SubmitKey || "";
  const receiverKey = config.storeClose004ReceiverKey || "";
  const otherKeys = [config.storeClose005SubmitKey, config.storeClose005ReceiverKey,
    config.stockCount005JobSubmitKey, config.stockCount005JobReceiverKey];
  const enabled = submitKey.length >= 32 && receiverKey.length >= 32 && submitKey !== receiverKey &&
    !otherKeys.includes(submitKey) && !otherKeys.includes(receiverKey);
  return createStoreCloseRouter({
    db, branchCode: "004", jobsTable: "ingest.store_close_jobs_004",
    submitKey, receiverKey, enabled, applyEnabled: enabled && config.storeClose004ApplyEnabled === true,
  });
}

function createStoreClose001Router({ config, db }) {
  const submitKey = config.storeClose001SubmitKey || "";
  const receiverKey = config.storeClose001ReceiverKey || "";
  const otherKeys = [
    config.storeClose004SubmitKey, config.storeClose004ReceiverKey,
    config.storeClose005SubmitKey, config.storeClose005ReceiverKey,
    config.stockCount004JobSubmitKey, config.stockCount004JobReceiverKey, config.stockCount004RetailUploadKey,
    config.stockCount005JobSubmitKey, config.stockCount005JobReceiverKey, config.stockCount005RetailUploadKey,
  ];
  const enabled = submitKey.length >= 32 && receiverKey.length >= 32 && submitKey !== receiverKey &&
    !otherKeys.includes(submitKey) && !otherKeys.includes(receiverKey);
  return createStoreCloseRouter({
    db, branchCode: "001", jobsTable: "ingest.store_close_jobs_001", submitKey, receiverKey, enabled,
    applyEnabled: enabled && config.storeClose001ApplyEnabled === true,
  });
}

function createStoreClose003Router({ db, config }) {
  const submitKey = config.storeClose003SubmitKey || "";
  const receiverKey = config.storeClose003ReceiverKey || "";
  const otherKeys = Object.entries(config)
    .filter(([name]) => /^(?:storeClose|stockCount)\d{3}.*Key$/.test(name) &&
      !["storeClose003SubmitKey", "storeClose003ReceiverKey"].includes(name))
    .map(([, value]) => value);
  const enabled = submitKey.length >= 32 && receiverKey.length >= 32 && submitKey !== receiverKey &&
    !otherKeys.includes(submitKey) && !otherKeys.includes(receiverKey);
  return createStoreCloseRouter({
    db, branchCode: "003", jobsTable: "ingest.store_close_jobs_003", submitKey, receiverKey,
    enabled, applyEnabled: enabled && config.storeClose003ApplyEnabled === true,
  });
}

module.exports = { createStoreClose005Router, createStoreClose004Router, createStoreClose003Router, createStoreClose001Router };
