"use strict";

const { parseBossAppointmentsGoogleConfig } = require("./services/bossAppointmentsGoogle");
const { parseBossAppointmentsLineConfig } = require("./services/bossAppointmentsLine");
const { inferEmbeddingDimension } = require("./embeddings/provider");
const { DEFAULT_USD_TO_THB_RATE } = require("./services/video-providers/videoStudioConstants");

function parseBool(value, fallback) {
  if (value == null || value === "") {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return fallback;
}

function parseIntWithFallback(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return fallback;
  }
  return Math.floor(n);
}

function parseFloatWithFallback(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return fallback;
  }
  return n;
}

function parseAllowlist(value) {
  if (!value) {
    return new Set();
  }
  return new Set(
    String(value)
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
}

function normalizeOrigin(value) {
  return String(value || "")
    .trim()
    .replace(/\/+$/g, "")
    .toLowerCase();
}

function parseCsvSet(value, options = {}) {
  if (!value) {
    return new Set();
  }
  const lowercase = Boolean(options.lowercase);
  const normalizer = typeof options.normalizer === "function" ? options.normalizer : null;
  return new Set(
    String(value)
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        if (normalizer) {
          return normalizer(entry);
        }
        return lowercase ? entry.toLowerCase() : entry;
      }),
  );
}

// Parse STAFF_BRANCH_ALLOWLISTS: "user1@example.com:001|002;user2@example.com:003"
// Returns Map<userId, Set<branchCode>>
function parseMultiValueMap(value, options = {}) {
  if (!value) {
    return new Map();
  }
  const normalizeKey = typeof options.normalizeKey === "function" ? options.normalizeKey : (k) => k;
  const normalizeItem = typeof options.normalizeItem === "function" ? options.normalizeItem : (v) => v;
  const entrySeparator = options.entrySeparator || ";";
  const valueSeparator = options.valueSeparator || "|";

  const map = new Map();
  for (const rawEntry of String(value).split(entrySeparator)) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const separatorIndex = entry.indexOf(":");
    if (separatorIndex <= 0 || separatorIndex === entry.length - 1) continue;
    const key = normalizeKey(entry.slice(0, separatorIndex).trim());
    if (!key) continue;
    const items = new Set(
      entry
        .slice(separatorIndex + 1)
        .trim()
        .split(valueSeparator)
        .map((v) => normalizeItem(v.trim()))
        .filter(Boolean),
    );
    if (items.size > 0) {
      map.set(key, items);
    }
  }
  return map;
}

function parseKeyValueMap(value, options = {}) {
  if (!value) {
    return new Map();
  }
  const normalizeKey = typeof options.normalizeKey === "function" ? options.normalizeKey : (entry) => entry;
  const normalizeValue =
    typeof options.normalizeValue === "function" ? options.normalizeValue : (entry) => entry;

  const map = new Map();
  for (const rawEntry of String(value).split(",")) {
    const entry = rawEntry.trim();
    if (!entry) {
      continue;
    }
    const separatorIndex = entry.indexOf(":");
    if (separatorIndex <= 0 || separatorIndex === entry.length - 1) {
      continue;
    }
    const key = normalizeKey(entry.slice(0, separatorIndex).trim());
    const parsedValue = normalizeValue(entry.slice(separatorIndex + 1).trim());
    if (!key || parsedValue == null || parsedValue === "") {
      continue;
    }
    map.set(key, parsedValue);
  }
  return map;
}

// Dedicated parser because branch evidence tokens are secrets and may contain
// ':' characters. Entries use `branch=token` and ';' between branches.
function parseBranchTokenMap(value) {
  const map = new Map();
  for (const rawEntry of String(value || "").split(";")) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const separatorIndex = entry.indexOf("=");
    if (separatorIndex <= 0 || separatorIndex === entry.length - 1) return new Map();
    const branchCode = entry.slice(0, separatorIndex).trim();
    const token = entry.slice(separatorIndex + 1).trim();
    if (!/^(000|001|003|004|005)$/.test(branchCode) || token.length < 32
        || map.has(branchCode) || [...map.values()].includes(token)) return new Map();
    map.set(branchCode, token);
  }
  return map;
}

function parseCookieSameSite(value, fallback = "lax") {
  const normalized = String(value || fallback).trim().toLowerCase();
  if (["lax", "strict", "none"].includes(normalized)) {
    return normalized;
  }
  return fallback;
}

function parseOptionalPositiveInt(value, fallback = null) {
  if (value == null || value === "") {
    return fallback;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    return fallback;
  }
  return n;
}

function parseOptionalRatio(value, fallback = null) {
  if (value == null || value === "") {
    return fallback;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    return fallback;
  }
  return n;
}

function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  const cookieSecure = parseBool(env.COOKIE_SECURE, nodeEnv === "production");
  const cookieSameSite = parseCookieSameSite(env.COOKIE_SAME_SITE, "lax");
  const embeddingProvider = String(env.EMBEDDING_PROVIDER || "mock").trim().toLowerCase();
  const embeddingModel = String(
    env.EMBEDDING_MODEL || (embeddingProvider === "openai" ? "text-embedding-3-small" : "mock-embedding-model"),
  ).trim();
  const embeddingDimension =
    parseOptionalPositiveInt(env.EMBEDDING_DIM, null) || inferEmbeddingDimension(embeddingModel) || 1536;

  return {
    nodeEnv,
    port: parseIntWithFallback(env.PORT, 3001),
    databaseUrl: env.DATABASE_URL || "",
    cipdataSupabaseUrl: env.CIPDATA_SUPABASE_URL || "",
    cipdataSupabaseServiceRoleKey: env.CIPDATA_SUPABASE_SERVICE_ROLE_KEY || "",
    authJwtSecret: env.AUTH_JWT_SECRET || "",
    bossAppointmentsDatabaseUrl: env.BOSS_APPOINTMENTS_DATABASE_URL || "",
    bossAppointmentsOwnerToken: env.BOSS_APPOINTMENTS_OWNER_TOKEN || "",
    bossAppointmentsGoogle: parseBossAppointmentsGoogleConfig(env),
    bossAppointmentsLine: parseBossAppointmentsLineConfig(env),
    cookieName: env.COOKIE_NAME || "admin_session",
    cookieSecure,
    cookieSameSite,
    sessionTtlHours: parseIntWithFallback(env.SESSION_TTL_HOURS, 12),
    trustProxy: parseBool(env.TRUST_PROXY, true),
    corsAllowedOrigins: parseCsvSet(env.CORS_ALLOWED_ORIGINS || "", {
      normalizer: normalizeOrigin,
    }),
    corsAllowAllOrigins: parseBool(env.CORS_ALLOW_ALL, false),
    loginRateLimitMax: parseIntWithFallback(env.LOGIN_RATE_LIMIT_MAX, 10),
    loginRateLimitWindowMs: parseIntWithFallback(env.LOGIN_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    maxUploadBytes: parseIntWithFallback(env.MAX_UPLOAD_MB, 25) * 1024 * 1024,
    defaultPeriodDays: parseIntWithFallback(env.DEFAULT_PERIOD_DAYS, 30),
    featureStockRequests: parseBool(env.FEATURE_STOCK_REQUESTS, false),
    featureCustomerPreorders: parseBool(env.FEATURE_CUSTOMER_PREORDERS, false),
    appCenterPublisherToken: env.SC_APP_CENTER_PUBLISHER_TOKEN || "",
    r2AccessKeyId: env.R2_ACCESS_KEY_ID || "",
    r2SecretAccessKey: env.R2_SECRET_ACCESS_KEY || "",
    r2Endpoint: env.R2_ENDPOINT || "",
    r2BucketName: env.R2_BUCKET_NAME || "",
    r2Region: env.R2_REGION || "auto",
    r2SignedUrlTtlSeconds: parseIntWithFallback(env.R2_SIGNED_URL_TTL_SECONDS, 300),
    focusLinePackageCleanupIntervalMs: parseIntWithFallback(env.FOCUS_LINE_PACKAGE_CLEANUP_INTERVAL_MS, 6 * 60 * 60 * 1000),
    preorderAttachmentCleanupIntervalMs: parseIntWithFallback(env.PREORDER_ATTACHMENT_CLEANUP_INTERVAL_MS, 15 * 60 * 1000),
    preorderPendingUploadMaxAgeMinutes: parseIntWithFallback(env.PREORDER_PENDING_UPLOAD_MAX_AGE_MINUTES, 60),
    featureMobilePda: parseBool(env.FEATURE_MOBILE_PDA, false),
    featureScpdaRead001: parseBool(env.FEATURE_SCPDA_READ_001, false),
    featureScpdaBranch004: parseBool(env.FEATURE_SCPDA_BRANCH_004, false),
    featureScpdaBranch005: parseBool(env.FEATURE_SCPDA_BRANCH_005, false),
    featureScpda004Areas: parseBool(env.FEATURE_SCPDA_004_AREAS, false),
    featureScpdaCounts001: parseBool(env.FEATURE_SCPDA_COUNTS_001, false),
    scpdaCountOperators001: env.SCPDA_COUNT_OPERATORS_001 || "",
    featureScpdaDaily004: parseBool(env.FEATURE_SCPDA_DAILY_004, false),
    featureScpdaDaily005: parseBool(env.FEATURE_SCPDA_DAILY_005, false),
    featureScpdaAnnual005: parseBool(env.FEATURE_SCPDA_ANNUAL_005, false),
    scpdaAnnualSubmitConfirmationHash: env.SCPDA_ANNUAL_SUBMIT_CONFIRMATION_HASH || "",
    scpdaDailyVersionPolicyJson: env.SCPDA_DAILY_VERSION_POLICY_JSON || "",
    scpdaPwaVersionCode: parseIntWithFallback(env.SCPDA_PWA_VERSION_CODE, 18),
    scpdaPwaOrigin: "https://sc-stockday-ordering.onrender.com",
    scpdaDriveClientId: env.SCPDA_DRIVE_CLIENT_ID || "",
    scpdaDriveClientSecret: env.SCPDA_DRIVE_CLIENT_SECRET || "",
    scpdaDriveRefreshToken: env.SCPDA_DRIVE_REFRESH_TOKEN || "",
    featureScpdaWeb001: parseBool(env.FEATURE_SCPDA_WEB_001, false),
    scpdaOperatorCredentialsJson: env.SCPDA_OPERATOR_CREDENTIALS_JSON || "",
    scpdaDeviceInvitationsJson: env.SCPDA_DEVICE_INVITATIONS_JSON || "[]",
    scpdaRevokedDeviceRefsJson: env.SCPDA_REVOKED_DEVICE_REFS_JSON || "[]",
    mobileEnrollCodeTtlSeconds: parseIntWithFallback(env.MOBILE_ENROLL_CODE_TTL_SECONDS, 60),
    mobileTokenTtlHours: parseIntWithFallback(env.MOBILE_TOKEN_TTL_HOURS, 24),
    embeddingProvider,
    embeddingModel,
    embeddingDimension,
    embeddingTimeoutMs: parseIntWithFallback(env.EMBEDDING_TIMEOUT_MS, 30_000),
    embeddingOpenAiBaseUrl: env.OPENAI_BASE_URL || "https://api.openai.com/v1",
    adminUsers: parseAllowlist(env.ADMIN_USERS),
    staffUsers: parseAllowlist(env.STAFF_USERS),
    branchUsers: parseAllowlist(env.BRANCH_USERS),
    adminPasswordHash: env.ADMIN_PASSWORD_HASH || "",
    staffPasswordHash: env.STAFF_PASSWORD_HASH || "",
    branchUserBranches: parseKeyValueMap(env.BRANCH_USER_BRANCHES || "", {
      normalizeKey: (entry) => String(entry || "").trim().toLowerCase(),
      normalizeValue: (entry) => String(entry || "").trim(),
    }),
    branchUserPasswordHashes: parseKeyValueMap(env.BRANCH_USER_PASSWORD_HASHES || "", {
      normalizeKey: (entry) => String(entry || "").trim().toLowerCase(),
      normalizeValue: (entry) => String(entry || "").trim(),
    }),
    posApiKeys: parseCsvSet(env.POS_API_KEYS || ""),
    // Separate branch-bound credentials for the dormant hourly evidence sink.
    // Empty by default: POST /captures fails closed with 503 until an operator
    // separately approves and provisions per-branch tokens.
    hourlyStockEvidenceBranchTokens: parseBranchTokenMap(
      env.HOURLY_STOCK_EVIDENCE_BRANCH_TOKENS || "",
    ),
    featureHourlyStockEvidence: parseBool(env.FEATURE_HOURLY_STOCK_EVIDENCE, false),
    featureHourlyStockEvidenceCompleteCohort: parseBool(env.FEATURE_HOURLY_STOCK_EVIDENCE_COMPLETE_COHORT, false),
    featureShopee004StockAvailability: parseBool(env.FEATURE_SHOPEE004_STOCK_AVAILABILITY, false),
    shopee004StockProjectionToken: String(env.SHOPEE004_STOCK_PROJECTION_TOKEN || ""),
    featureShopee004StockExceptionAdmin: parseBool(env.FEATURE_SHOPEE004_STOCK_EXCEPTION_ADMIN, false),
    shopee004StockReviewToken: String(env.SHOPEE004_STOCK_REVIEW_TOKEN || ""),
    featureHourlyStockEvidenceRetention: parseBool(env.FEATURE_HOURLY_STOCK_EVIDENCE_RETENTION, false),
    hourlyStockEvidenceRetentionDays: /^\d+$/.test(String(env.HOURLY_STOCK_EVIDENCE_RETENTION_DAYS ?? "30"))
      ? Number(env.HOURLY_STOCK_EVIDENCE_RETENTION_DAYS ?? "30") : NaN,
    // Until lateness policy is approved, summaries cannot qualify a window.
    hourlyStockEvidenceMaxSlotDelaySeconds: /^\d+$/.test(String(env.HOURLY_STOCK_EVIDENCE_MAX_SLOT_DELAY_SECONDS || ""))
      ? Number(env.HOURLY_STOCK_EVIDENCE_MAX_SLOT_DELAY_SECONDS) : null,
    syncV2AllowedDatasets: parseCsvSet(env.SYNC_V2_ALLOWED_DATASETS || "", { lowercase: true }),
    stockCount001RetailUploadKey: env.STOCK_COUNT_001_RETAIL_UPLOAD_KEY || "",
    stockCount001JobSubmitKey: env.STOCK_COUNT_001_JOB_SUBMIT_KEY || "",
    stockCount001JobReceiverKey: env.STOCK_COUNT_001_JOB_RECEIVER_KEY || "",
    stockCount003RetailUploadKey: env.STOCK_COUNT_003_RETAIL_UPLOAD_KEY || "",
    stockCount003JobSubmitKey: env.STOCK_COUNT_003_JOB_SUBMIT_KEY || "",
    stockCount003JobReceiverKey: env.STOCK_COUNT_003_JOB_RECEIVER_KEY || "",
    stockCount003ApplyEnabled: env.STOCK_COUNT_003_ENABLE_APPLY === "true",
    stockCount004RetailUploadKey: env.STOCK_COUNT_004_RETAIL_UPLOAD_KEY || "",
    stockCount004JobSubmitKey: env.STOCK_COUNT_004_JOB_SUBMIT_KEY || "",
    stockCount004JobReceiverKey: env.STOCK_COUNT_004_JOB_RECEIVER_KEY || "",
    stockCount005RetailUploadKey: env.STOCK_COUNT_005_RETAIL_UPLOAD_KEY || "",
    stockCount005JobSubmitKey: env.STOCK_COUNT_005_JOB_SUBMIT_KEY || "",
    stockCount005JobReceiverKey: env.STOCK_COUNT_005_JOB_RECEIVER_KEY || "",
    storeClose001SubmitKey: env.STORE_CLOSE_001_SUBMIT_KEY || "",
    storeClose001ReceiverKey: env.STORE_CLOSE_001_RECEIVER_KEY || "",
    storeClose001ApplyEnabled: env.STORE_CLOSE_001_ENABLE_APPLY === "true",
    storeClose003SubmitKey: env.STORE_CLOSE_003_SUBMIT_KEY || "",
    storeClose003ReceiverKey: env.STORE_CLOSE_003_RECEIVER_KEY || "",
    storeClose003ApplyEnabled: env.STORE_CLOSE_003_ENABLE_APPLY === "true",
    storeClose004SubmitKey: env.STORE_CLOSE_004_SUBMIT_KEY || "",
    storeClose004ReceiverKey: env.STORE_CLOSE_004_RECEIVER_KEY || "",
    storeClose004ApplyEnabled: env.STORE_CLOSE_004_ENABLE_APPLY === "true",
    storeClose005SubmitKey: env.STORE_CLOSE_005_SUBMIT_KEY || "",
    storeClose005ReceiverKey: env.STORE_CLOSE_005_RECEIVER_KEY || "",
    storeClose005ApplyEnabled: env.STORE_CLOSE_005_ENABLE_APPLY === "true",
    stockCount005ReviewedCatchupSha: env.STOCK_COUNT_005_REVIEWED_CATCHUP_SHA256 || "",
    stockCount005ReviewedWorkbookSha: env.STOCK_COUNT_005_REVIEWED_WORKBOOK_SHA256 || "",
    syncV2AllowedBranches: parseCsvSet(env.SYNC_V2_ALLOWED_BRANCHES || ""),
    syncV2MaxBatchRecords: parseIntWithFallback(env.SYNC_V2_MAX_BATCH_RECORDS, 100),
    featureTransferDeltaApply: parseBool(env.FEATURE_TRANSFER_DELTA_APPLY, false),
    transferDeltaBranches: parseCsvSet(env.TRANSFER_DELTA_BRANCHES || ""),
    featureTransferDeltaHardTombstones: parseBool(env.FEATURE_TRANSFER_DELTA_HARD_TOMBSTONES, false),
    featureTransferDeltaEvidenceApi: parseBool(env.FEATURE_TRANSFER_DELTA_EVIDENCE_API, false),
    transferDeltaEvidenceToken: env.TRANSFER_DELTA_EVIDENCE_TOKEN || "",
    crmMirrorBaseUrl: env.CRM_MIRROR_BASE_URL || "",
    crmMirrorInternalToken: env.CRM_MIRROR_INTERNAL_TOKEN || "",
    crmMirrorTimeoutMs: parseIntWithFallback(env.CRM_MIRROR_TIMEOUT_MS, 30_000),
    crmAdaLinkAdminToken: env.SCCRM_ADA_LINK_ADMIN_TOKEN || "",
    erpProductCatalogInternalToken: env.ERP_PRODUCT_CATALOG_INTERNAL_TOKEN || "",
    staffBranchAllowlists: parseMultiValueMap(env.STAFF_BRANCH_ALLOWLISTS || "", {
      normalizeKey: (k) => String(k || "").trim().toLowerCase(),
      normalizeItem: (v) => (/^\d{3}$/.test(String(v || "").trim()) ? String(v).trim() : null),
    }),

    // AI Video Content Studio (Phase 1)
    featureVideoStudio: parseBool(env.FEATURE_VIDEO_STUDIO, false),
    videoProviderDefault: env.VIDEO_PROVIDER_DEFAULT || "mock",
    videoProviderEnabled: parseCsvSet(env.VIDEO_PROVIDER_ENABLED || "mock,openai", {
      lowercase: true,
    }),
    videoProviderApiKey:
      env.VIDEO_PROVIDER_API_KEY || (env.VIDEO_PROVIDER_DEFAULT === "openai" ? env.OPENAI_API_KEY || "" : "") || "",
    videoProviderModel: env.VIDEO_PROVIDER_MODEL || "sora-2",
    // Reserved, unused this phase: will authenticate provider webhook callbacks once
    // Phase 2 moves off polling.
    videoProviderWebhookSecret: env.VIDEO_PROVIDER_WEBHOOK_SECRET || "",
    videoStorageProvider: env.VIDEO_STORAGE_PROVIDER || "local",
    videoStorageLocalDir: env.VIDEO_STORAGE_LOCAL_DIR || "./data/video-studio",
    // Reserved for an r2 storage adapter (not implemented this phase).
    videoStorageBucket: env.VIDEO_STORAGE_BUCKET || "",
    videoStoragePublicBaseUrl: env.VIDEO_STORAGE_PUBLIC_BASE_URL || "",
    videoSignedUrlSecret: env.VIDEO_SIGNED_URL_SECRET || env.AUTH_JWT_SECRET || "",
    videoMaxPromptLength: parseIntWithFallback(env.VIDEO_MAX_PROMPT_LENGTH, 4000),
    videoMaxUploadBytes: parseIntWithFallback(env.VIDEO_MAX_UPLOAD_MB, 50) * 1024 * 1024,
    videoMaxJobsPerUserPerDay: parseIntWithFallback(env.VIDEO_MAX_JOBS_PER_USER_PER_DAY, 20),
    videoMaxConcurrentJobsPerUser: parseIntWithFallback(env.VIDEO_MAX_CONCURRENT_JOBS_PER_USER, 3),
    videoMaxRetries: parseIntWithFallback(env.VIDEO_MAX_RETRIES, 3),
    videoPollIntervalMs: parseIntWithFallback(env.VIDEO_POLL_INTERVAL_MS, 10000),
    videoMaxPollMinutes: parseIntWithFallback(env.VIDEO_MAX_POLL_MINUTES, 30),
    // Display-only conversion for the Usage & Cost dashboard — not a live FX rate,
    // update manually via env var when it drifts too far from reality.
    usdToThbRate: parseFloatWithFallback(env.USD_TO_THB_RATE, DEFAULT_USD_TO_THB_RATE),
    // No R2/S3 adapter yet — local disk is the only storage, and it's not
    // durable, so old files get swept off disk automatically after this many
    // days (DB row + job history stay, only the bytes on disk are removed).
    videoLocalAssetRetentionDays: parseIntWithFallback(env.VIDEO_LOCAL_ASSET_RETENTION_DAYS, 3),
    videoAssetCleanupIntervalMs: parseIntWithFallback(env.VIDEO_ASSET_CLEANUP_INTERVAL_MS, 6 * 60 * 60 * 1000),

    // Nightly stock-recommendation snapshot refresh. Off by default — an operator
    // opts in once the branch-morning sync window is known, so the job doesn't
    // start firing against a fresh deploy before anyone's looked at the schedule.
    featureStockRecommendationCron: parseBool(env.FEATURE_STOCK_RECOMMENDATION_CRON, false),
    // Default 06:00 Asia/Bangkok — after the branch morning sync (soldqty pulled
    // "every morning") has landed, before staff start their shift.
    stockRecommendationCronExpression: env.STOCK_RECOMMENDATION_CRON_EXPRESSION || "0 6 * * *",
    stockRecommendationCronTimezone: env.STOCK_RECOMMENDATION_CRON_TIMEZONE || "Asia/Bangkok",
    stockRecommendationCronTargetDays: [...parseCsvSet(env.STOCK_RECOMMENDATION_CRON_TARGET_DAYS || "90")]
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0),
    // WP3 recommendation current-stock reader. Legacy is deliberately the
    // only default. Shadow sampling and normalized freshness require explicit
    // human-selected values; this candidate does not invent rollout policy.
    stockRecommendationReaderMode: ["legacy", "shadow", "normalized"].includes(
      String(env.STOCK_RECOMMENDATION_READER_MODE || "legacy").trim().toLowerCase(),
    )
      ? String(env.STOCK_RECOMMENDATION_READER_MODE || "legacy").trim().toLowerCase()
      : "legacy",
    stockRecommendationMaxStockAgeHours: parseOptionalPositiveInt(
      env.STOCK_RECOMMENDATION_MAX_STOCK_AGE_HOURS,
      null,
    ),
    stockRecommendationShadowSampleRate: parseOptionalRatio(
      env.STOCK_RECOMMENDATION_SHADOW_SAMPLE_RATE,
      null,
    ),
    stockRecommendationShadowRetentionDays: parseOptionalPositiveInt(
      env.STOCK_RECOMMENDATION_SHADOW_RETENTION_DAYS,
      30,
    ),
    // Normalized activation is fail-safe: the mode alone is insufficient.
    // Operators must name one or more branches, or explicitly choose "all".
    stockRecommendationNormalizedCanaryBranches:
      env.STOCK_RECOMMENDATION_NORMALIZED_CANARY_BRANCHES == null
      || String(env.STOCK_RECOMMENDATION_NORMALIZED_CANARY_BRANCHES).trim() === ""
        ? null
        : [...parseCsvSet(env.STOCK_RECOMMENDATION_NORMALIZED_CANARY_BRANCHES)]
          .map((value) => String(value).trim().toLowerCase())
          .filter((value) => value === "all" || /^\d{3}$/.test(value))
          .sort(),
  };
}

module.exports = {
  loadConfig,
};
