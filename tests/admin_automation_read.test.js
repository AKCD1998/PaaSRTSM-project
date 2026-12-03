"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { randomBytes } = require("node:crypto");
const request = require("supertest");
const { Pool } = require("pg");
const { createApp } = require("../apps/admin-api/src/server");
const { loadConfig } = require("../apps/admin-api/src/config");
const { signSessionToken } = require("../apps/admin-api/src/auth/session");
const { routes, areas, matchRead } = require("../apps/admin-api/src/auth/automation-read-catalog");

const config = loadConfig({ NODE_ENV: "test", AUTH_JWT_SECRET: randomBytes(32).toString("hex"), FEATURE_CUSTOMER_PREORDERS: "true" });
const keyRoute = "/api/admin/automation-keys";
const catalog = "/api/automation/read-catalog";
const credentials = "X-SC-Read-Key";
function cookie(role) {
  return config.cookieName + "=" + signSessionToken({sub:"test-"+role, role, csrf:"fixture"},config);
}
function build(db) { return createApp({ db, config, preorderStorageProvider: {} }).app; }

test("machine reads are closed by default and do not fall back to another credential", async () => {
  const app = build({ query: async () => { throw Error("offline"); } });
  await request(app).get(catalog).expect(401);
  await request(app).get(catalog).set(credentials, "invalid").expect(401);
  const token = "scr_"+randomBytes(32).toString("base64url");
  await request(app).get(catalog).set(credentials,token).expect(503);
  await request(app).get(catalog).set(credentials,token).set("Cookie",cookie("admin")).expect(401);
  await request(app).get("/admin/me").set(credentials,token).expect(403);
  await request(app).post("/api/branch-stock/sync").set(credentials,token).expect(403);
  await request(app).get(keyRoute).set(credentials,token).expect(403);
  await request(app).delete(keyRoute+"/anything").set(credentials,token).expect(403);
  await request(app).post(keyRoute).set("Cookie",cookie("staff")).expect(403);
  await request(app).post(keyRoute).set("Cookie",cookie("admin")).expect(403);
  await request(app).post(keyRoute).expect(401);
});

test("each catalog operation resolves to a real application route and HTTP method", () => {
  const app = build({});
  function isMounted(stack, path, method) {
    return stack.some(layer => {
      if (!layer.match(path)) return false;
      if (layer.route) return Boolean(layer.route.methods[method]);
      return layer.handle.stack && isMounted(layer.handle.stack, path.slice(layer.path.length) || "/", method);
    });
  }
  const ids = { code:"IC-001", number:"1", month:"2026-12", branch:"004",
    digest:"a".repeat(64), uuid:"12345678-1234-1234-1234-123456789abc",
    preorder:"PRE-20261203-004-0001", request:"SRQ-20261203-004-000001" };
  for (const entry of routes) {
    const url = entry.path.replace(/:(\w+)/g, (_, key) => ids[key]);
    assert.deepEqual(matchRead(entry.method, url), entry);
    assert.ok(isMounted(app._router.stack,url,entry.method.toLowerCase()), entry.method+" "+entry.path);
  }
});

// Run only against a freshly created, explicitly named disposable local DB.
// Fixtures are created without IF NOT EXISTS so a populated DB is never reused.
const localTestDb = process.env.SC_AUTOMATION_KEYS_TEST_DATABASE;
test("PostgreSQL enforces key issuance, area scope, quota, expiry and immediate revocation", {skip: !localTestDb}, async t => {
  const url = new URL(localTestDb);
  assert.ok(["127.0.0.1","localhost"].includes(url.hostname) && /^\/sc_key_test_[a-z0-9_]+$/.test(url.pathname));
  const db = new Pool({connectionString:localTestDb});
  t.after(() => db.end());
  const migration = name => readFileSync(resolve(__dirname,"..","migrations",name),"utf8");
  assert.deepEqual((await db.query("SELECT to_regclass('public.admin_read_keys') AS t, to_regclass('public.audit_logs') AS a")).rows[0],{t:null,a:null});
  await db.query(migration("010_add_audit_logs.sql"));
  await db.query(migration("096_admin_read_keys.sql"));
  await db.query(`CREATE SCHEMA core;
    CREATE TABLE core.branches(branch_code text, branch_name text, is_hq boolean, is_active boolean);
    INSERT INTO core.branches VALUES ('001','Fixture branch',false,true);
    CREATE TABLE core.branch_staff(staff_id int, branch_code text, display_name text, role text,
        is_active boolean,is_probationary boolean,note text,hire_date date);
    INSERT INTO core.branch_staff VALUES(1,'001','Demo employee','staff',true,false,null,null);`);
  await db.query(migration("096_admin_read_keys.sql"));
  const app = build(db);
  const admin = request(app);
  const issue = grants => admin.post(keyRoute).set("Cookie",cookie("admin")).set("X-CSRF-Token","fixture")
    .send({name:"test cloud",areas:grants,expiresInDays:30});
  await issue(["typo"]).expect(400);
  const issued = (await issue(areas).expect(201)).body;
  const header = { [credentials]:issued.key };
  assert.match(issued.key,/^scr_[A-Za-z0-9_-]{43}$/);
  const list = await admin.get(keyRoute).set("Cookie",cookie("admin")).expect(200);
  assert.equal(list.body.keys[0].id, issued.id);
  assert.equal(list.text.includes(issued.key),false);
  assert.equal("digest" in list.body.keys[0],false);
  const all = await admin.get(catalog).set(header).expect(200);
  assert.deepEqual(all.body.areas, areas);
  assert.equal(all.body.routes.length,routes.length);
  const roster = await admin.get("/api/admin/branch-staff").set(header).expect(200);
  assert.equal(roster.body.staff[0].displayName,"Demo employee");
  assert.equal(roster.headers["set-cookie"],undefined);
  await admin.get("/api/admin/branch-staff").expect(401);
  await admin.get("/api/admin/order-requests").set(header).set("X-SC-Read-Branch","999").expect(400);
  await admin.get(catalog).set(credentials,"scr_"+randomBytes(32).toString("base64url")).expect(401);
  const limited = (await issue(["inventory"]).expect(201)).body;
  const limitedHeader = { [credentials]:limited.key };
  await admin.get("/api/admin/sccrm-members").set(limitedHeader).expect(403);
  await admin.get("/api/admin/branch-stock?limit=0").set(limitedHeader).expect(400);
  await admin.post(keyRoute).set(limitedHeader).expect(403);
  const inventory = await admin.get(catalog).set(limitedHeader).expect(200);
  assert.ok(inventory.body.routes.every(r=>r.area==="inventory"));
  // Seed the current window close to its limit, then issue parallel requests.
  await db.query("UPDATE public.admin_read_keys SET rate_count=55,rate_minute=date_trunc('minute',now()) WHERE id=$1",[issued.id]);
  const calls = await Promise.all(Array.from({length:10},()=>admin.get(catalog).set(header)));
  assert.equal(calls.filter(r=>r.status===200).length,5);
  assert.equal(calls.filter(r=>r.status===429).length,5);
  for (let i=0;i<2;i++) await admin.delete(keyRoute+"/"+issued.id).set("Cookie",cookie("admin")).set("X-CSRF-Token","fixture").expect(200);
  await admin.get(catalog).set(header).expect(401);
  await admin.get(catalog).set(limitedHeader).expect(200);
  await db.query("UPDATE public.admin_read_keys SET expires_at=now() WHERE id=$1",[limited.id]);
  await admin.get(catalog).set(limitedHeader).expect(401);
  const logs = (await db.query("SELECT actor_id,target_id,success FROM public.audit_logs")).rows;
  assert.ok(logs.some(log=>log.actor_id===limited.id && log.success===false));
  assert.ok(logs.every(log=>!log.target_id.includes("?")));
});
