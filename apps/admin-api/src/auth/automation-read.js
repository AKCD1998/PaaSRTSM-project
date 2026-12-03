"use strict";

const { createHash, randomBytes, randomUUID } = require("node:crypto");
const express = require("express");
const { areas, routes, matchRead, discovery } = require("./automation-read-catalog");

const header = "x-sc-read-key";
const principal = Symbol("verified automation reader");
const keyPattern = /^scr_[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = value => createHash("sha256").update(value).digest("hex");
const fields = "id, name, areas, created_by, created_at, expires_at, revoked_at, revoked_by, last_used_at";
const perMinute = 60;

// Check expiry/revocation, count uses across replicas and record admission in
// one DB statement. Audit only the route template, never a URL, search or key.
const admitSql = `
  WITH used AS (
    UPDATE public.admin_read_keys SET
      last_used_at=statement_timestamp(), rate_minute=date_trunc('minute',statement_timestamp()),
      rate_count=CASE WHEN rate_minute=date_trunc('minute',statement_timestamp())
                      THEN least(rate_count+1,$3::int+1) ELSE 1 END
    WHERE digest=$1 AND revoked_at IS NULL AND expires_at>statement_timestamp()
    RETURNING id, areas, rate_count
  ), admission AS (
    SELECT id, areas, CASE WHEN rate_count>$3 THEN 429
      WHEN $2::text IS NOT NULL AND NOT ($2=ANY(areas)) THEN 403 ELSE 200 END AS status FROM used
  ), logged AS (
    INSERT INTO public.audit_logs(actor_role,actor_id,action,target_type,target_id,success,request_id)
    SELECT 'system',id::text,'automation.read.admission','route',$4,status=200,$5 FROM admission
    WHERE status<>429
  ) SELECT id,areas,status FROM admission`;

function automationReadGate(db) {
  return async function checkMachineKey(req, res, next) {
    const key = req.headers[header];
    if (key === undefined) return next();
    res.set("Cache-Control", "private, no-store");
    delete req.headers[header];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i].toLowerCase() === header) req.rawHeaders[i + 1] = "[redacted]";
    }
    if (typeof key !== "string" || !keyPattern.test(key) || req.headers.cookie || req.headers.authorization) {
      return res.status(401).json({ error: "Invalid automation credentials" });
    }
    const route = matchRead(req.method, req.path);
    if (!route) return res.status(403).json({ error: "Outside the automation read catalog" });
    try {
      const { rows } = await db.query(admitSql, [digest(key), route.area, perMinute, route.method+" "+route.path, req.requestId]);
      const entry = rows[0];
      if (!entry) return res.status(401).json({ error: "Invalid or inactive automation key" });
      if (entry.status === 429) return res.status(429).set("Retry-After","60").json({ error: "Automation rate limit" });
      if (entry.status !== 200) return res.status(403).json({ error: "Area not granted" });
      if (route.path === discovery) {
        return res.json({ areas: entry.areas, routes: routes.filter(item => entry.areas.includes(item.area)) });
      }
      const branch = req.headers["x-sc-read-branch"] ?? null;
      if (branch !== null) {
        if (route.area !== "ordering" || !/^[0-9]{3}$/.test(branch)) {
          return res.status(400).json({ error: "Branch context applies to ordering reads only" });
        }
        const active = await db.query("SELECT 1 FROM core.branches WHERE branch_code=$1 AND is_active=TRUE", [branch]);
        if (!active.rowCount) return res.status(400).json({ error: "Unknown or inactive branch" });
      }
      req[principal] = {
        userId: "automation:" + entry.id, role: "admin", csrf: null, isAutomationRead: true,
        branchCode: branch, actorBranchCode: null, effectiveBranchCode: branch, isBranchOverride: Boolean(branch),
      };
      return next();
    } catch {
      return res.status(503).json({ error: "Automation authorization unavailable", request_id: req.requestId });
    }
  };
}

function createReadKeyManagement({ db, requireAuthMiddleware, requireRoleMiddleware, requireCsrfMiddleware }) {
  const router = express.Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
  router.use(requireAuthMiddleware, requireRoleMiddleware("admin"));
  const run = handler => (req, res, next) => handler(req, res).catch(next);
  router.get("/", run(async (_req, res) => {
    const result = await db.query("SELECT "+fields+" FROM public.admin_read_keys ORDER BY created_at DESC");
    res.json({ availableAreas: areas, keys: result.rows });
  }));
  router.use(requireCsrfMiddleware);
  router.post("/", run(async (req, res) => {
    const { name, areas: grants, expiresInDays } = req.body || {};
    if (typeof name !== "string" || !name.trim() || name.trim().length > 80 ||
        !Array.isArray(grants) || !grants.length || grants.length > areas.length ||
        new Set(grants).size !== grants.length || !grants.every(area => areas.includes(area)) ||
        !Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 90) {
      return res.status(400).json({ error: "Supply a name, distinct read areas and an expiry of 1–90 days" });
    }
    const key = "scr_" + randomBytes(32).toString("base64url");
    const result = await db.query(
      `INSERT INTO public.admin_read_keys(id,name,digest,areas,created_by,expires_at)
       VALUES ($1,$2,$3,$4,$5,now()+$6::int*interval '1 day') RETURNING ${fields}`,
      [randomUUID(),name.trim(),digest(key),grants,req.auth.userId,expiresInDays],
    );
    res.status(201).json({ ...result.rows[0], key });
  }));
  router.delete("/:id", run(async (req, res) => {
    if (!uuid.test(req.params.id)) return res.status(400).json({ error: "Invalid key ID" });
    const result = await db.query(
      `UPDATE public.admin_read_keys SET revoked_at=COALESCE(revoked_at,now()),revoked_by=COALESCE(revoked_by,$2)
       WHERE id=$1 RETURNING ${fields}`, [req.params.id,req.auth.userId],
    );
    if (!result.rows.length) return res.status(404).json({ error: "Unknown key ID" });
    res.json(result.rows[0]);
  }));
  return router;
}
module.exports = { automationReadGate, createReadKeyManagement, principal, discovery };
