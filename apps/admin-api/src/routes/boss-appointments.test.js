"use strict";

const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");
const request = require("supertest");
const { loadConfig } = require("../config");
const { createApp } = require("../server");

const databaseUrl = process.env.BOSS_APPOINTMENTS_TEST_DATABASE_URL;
const base = "/api/boss-appointments";

test("the static site has browser access only to the appointment API", async () => {
  const db = { query: () => assert.fail("CORS requests should not use the database") };
  const api = request(createApp({ config: loadConfig({}), db }).app);
  const origin = "https://sc-boss-appointments.onrender.com";

  await api.options(`${base}/owner/settings`).set("Origin", origin)
    .set("Access-Control-Request-Method", "PATCH")
    .set("Access-Control-Request-Headers", "authorization,content-type")
    .expect("Access-Control-Allow-Origin", origin)
    .expect("Access-Control-Allow-Headers", "Content-Type, Authorization")
    .expect(204);
  await api.options(`${base}-test`).set("Origin", origin).expect(403);
  await api.options("/admin/health").set("Origin", origin).expect(403);
  await api.options(`${base}/owner/settings`)
    .set("Origin", "https://unrelated.example").expect(403);
});

test("appointment routes require both new keys and never fall back to the shared database", async () => {
  const db = { query: () => assert.fail("disabled appointment routes should not use the database") };
  const token = randomBytes(32).toString("base64url");
  const wrongUrl = "postgresql://boss_appointments_app:fixture@127.0.0.1/sc_drug_db";
  const dedicatedUrl = "postgresql://boss_appointments_app:fixture@127.0.0.1/boss_appointments";
  const adminUrl = "postgresql://postgres:fixture@127.0.0.1/boss_appointments";
  for (const env of [
    { BOSS_APPOINTMENTS_DATABASE_URL: dedicatedUrl },
    { BOSS_APPOINTMENTS_OWNER_TOKEN: token, DATABASE_URL: wrongUrl },
    { BOSS_APPOINTMENTS_OWNER_TOKEN: token, BOSS_APPOINTMENTS_DATABASE_URL: wrongUrl },
    { BOSS_APPOINTMENTS_OWNER_TOKEN: token, BOSS_APPOINTMENTS_DATABASE_URL: adminUrl },
  ]) {
    const { app, bossAppointmentsDb } = createApp({ config: loadConfig(env), db });
    const api = request(app);
    try {
      await api.get(base).expect(404);
      await api.get("/admin/health").expect(200);
    } finally {
      if (bossAppointmentsDb) await bossAppointmentsDb.end();
    }
  }
});

test("appointment API on disposable Postgres", { skip: !databaseUrl }, async (t) => {
  const target = new URL(databaseUrl);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.pathname, "/boss_appointments");
  const db = new Pool({ connectionString: databaseUrl });
  t.after(() => db.end());
  const migration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/001_init.sql"), "utf8");
  const ownerMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/002_owner_sessions.sql"), "utf8");
  await db.query("CREATE DATABASE boss_appointments_legacy_fixture TEMPLATE template0");
  const otherDbUrl = new URL(target);
  otherDbUrl.pathname = "/boss_appointments_legacy_fixture";
  const otherDb = new Pool({ connectionString: otherDbUrl.href });
  t.after(() => otherDb.end());
  const otherClient = await otherDb.connect();
  try {
    await assert.rejects(otherClient.query(migration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(ownerMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    const { rows: [legacy] } = await otherClient.query("SELECT to_regnamespace('boss_appointments') AS schema_oid");
    assert.equal(legacy.schema_oid, null);
  } finally {
    otherClient.release();
  }

  const runtimePassword = randomBytes(24).toString("hex");
  await db.query(`CREATE ROLE boss_appointments_app LOGIN PASSWORD '${runtimePassword}'`);
  await db.query(migration);
  await db.query(ownerMigration);
  await otherDb.query("CREATE TABLE public.appointments_isolation_fixture (id integer)");
  const { rows: [legacyPrivileges] } = await otherDb.query(`
    SELECT has_table_privilege('boss_appointments_app',
      'public.appointments_isolation_fixture', 'SELECT, INSERT, UPDATE, DELETE') AS can_access
  `);
  assert.equal(legacyPrivileges.can_access, false);

  const token = randomBytes(32).toString("base64url");
  const runtimeUrl = new URL(target);
  runtimeUrl.username = "boss_appointments_app";
  runtimeUrl.password = runtimePassword;
  runtimeUrl.searchParams.set("sslmode", "disable");
  const config = loadConfig({
    BOSS_APPOINTMENTS_OWNER_TOKEN: token,
    BOSS_APPOINTMENTS_DATABASE_URL: runtimeUrl.href,
    TRUST_PROXY: "true",
  });
  const legacyDb = { query: () => assert.fail("appointments must not query the shared database") };
  const { app, bossAppointmentsDb } = createApp({ config, db: legacyDb });
  assert.ok(bossAppointmentsDb);
  t.after(() => bossAppointmentsDb.end());
  await assert.rejects(bossAppointmentsDb.query("DELETE FROM boss_appointments.bookings"), { code: "42501" });
  await assert.rejects(bossAppointmentsDb.query("CREATE TABLE public.not_allowed(x int)"), { code: "42501" });
  const api = request(app);
  await api.get("/boss-appointments/owner/").expect("Content-Security-Policy", /form-action 'none'/)
    .expect(200, /autocomplete="current-password"/);
  const owner = (method, path) => api[method](`${base}/owner${path}`).set("Authorization", `Bearer ${token}`);
  const status = (await api.get(base).expect(200)).body;
  assert.deepEqual(Object.keys(status).sort(), ["accepting", "first_date", "last_date", "timezone"]);
  assert.equal(status.timezone, "Asia/Bangkok");
  assert.equal(status.accepting, false);
  const today = Date.parse(`${status.first_date}T00:00:00Z`);
  const nextDay = new Date(today + 86_400_000);
  const date = nextDay.toISOString().slice(0, 10);
  const until = new Date(today + 2 * 86_400_000).toISOString().slice(0, 10);
  const weekday = nextDay.getUTCDay() || 7;
  const slots = () => api.get(`${base}/slots`).query({ date });
  const calendar = () => owner("get", "/calendar").query({ from: date, until });
  const booking = { date, name: "ผู้แทนทดสอบ", company: "บริษัททดสอบ", phone: "+66 80000-0123" };
  const reserve = (time) => api.post(`${base}/bookings`).send({ ...booking, time });

  await api.get(`${base}/owner/calendar`).query({ from: date, until }).expect(401);
  await api.patch(`${base}/owner/settings`).send({ accepting: true }).expect(401);
  await reserve("09:00").expect(403);
  await slots().expect(403);
  const weekly_hours = [{ weekday, start: "09:00", end: "11:00" }];
  await owner("patch", "/settings").send({ weekly_hours, accepting: true }).expect(200);
  await db.query(migration);
  const saved = (await owner("get", "/settings").expect(200)).body;
  assert.equal(saved.accepting, true);
  assert.deepEqual(saved.weekly_hours, weekly_hours);
  const available = (await slots().expect(200)).body;
  assert.deepEqual(available, { times: ["09:00", "09:30", "10:00", "10:30"] });
  await api.get(`${base}/slots`).query({ date: "2026-02-30" }).expect(400);

  const concurrent = await Promise.all([reserve("09:00"), reserve("09:00")]);
  assert.deepEqual(concurrent.map((reply) => reply.status).sort(), [201, 409]);
  assert.deepEqual(concurrent.find((reply) => reply.status === 201).body, { date, start: "09:00", end: "09:30" });
  const firstCalendar = (await calendar().expect(200)).body;
  assert.equal(firstCalendar.bookings.length, 1);
  const savedBooking = firstCalendar.bookings[0];
  assert.equal(savedBooking.name, booking.name);
  assert.equal(savedBooking.phone, "+66800000123");
  assert.equal((await calendar().expect(200)).headers["cache-control"], "private, no-store");

  await owner("patch", "/settings").send({ weekly_hours: [{ weekday, start: "09:15", end: "11:00" }] }).expect(200);
  assert.deepEqual((await slots().expect(200)).body.times, ["09:45", "10:15"]);
  const block = (await owner("post", "/blocks").send({
    start: `${date}T09:30`, end: `${date}T10:10`,
  }).expect(201)).body;
  assert.deepEqual((await slots().expect(200)).body.times, ["10:15"]);
  await owner("put", `/blocks/${block.id}`).send({
    start: `${date}T00:00`, end: `${until}T00:00`,
  }).expect(200);
  assert.deepEqual((await slots().expect(200)).body.times, []);
  assert.equal((await calendar().expect(200)).body.bookings.length, 1);
  await owner("delete", `/blocks/${block.id}`).expect(204);
  await owner("post", `/bookings/${savedBooking.id}/cancel`).expect(204);
  await owner("post", `/bookings/${savedBooking.id}/cancel`).expect(204);
  assert.deepEqual((await calendar().expect(200)).body, { bookings: [], blocks: [] });
  assert.deepEqual((await slots().expect(200)).body.times, ["09:15", "09:45", "10:15"]);
  await owner("patch", "/settings").send({ accepting: false }).expect(200);
  await reserve("09:15").expect(403);
  assert.deepEqual((await owner("get", "/settings").expect(200)).body.weekly_hours,
    [{ weekday, start: "09:15", end: "11:00" }]);

  const malformed = (edge) => api.post(`${base}/bookings`).set("X-Forwarded-For", `192.0.2.23, ${edge}`)
    .type("json").send('{"phone":"private-test-contact"');
  const rejected = await malformed("172.64.0.1").expect(400);
  assert.doesNotMatch(rejected.text, /private-test-contact/);
  const edges = ["172.64.0.1", "104.16.0.1"];
  const burst = () => Promise.all(Array.from({ length: 13 }, (_, index) => malformed(edges[index % 2])));
  let replies = await burst();
  if (!replies.some((reply) => reply.status === 429)) replies = await burst();
  assert.ok(replies.some((reply) => reply.status === 429 && reply.headers["retry-after"] === "60"));

  const origin = "https://paasrtsm-project.onrender.com";
  const credentials = { username: "boss-fixture", password: "Fixture-password-only" };
  const auth = (action, source = origin) => api.post(`${base}/owner/auth/${action}`).set("Origin", source);
  await auth("setup").send(credentials).expect(401);
  await auth("setup", "https://unrelated.example").set("Authorization", `Bearer ${token}`).send(credentials).expect(403);
  await auth("login").send(credentials).expect(401);
  await auth("setup").set("Authorization", `Bearer ${token}`).send(credentials).expect(201);
  await auth("setup").set("Authorization", `Bearer ${token}`).send(credentials).expect(409);
  await owner("get", "/settings").expect(401);
  await auth("login").send({ ...credentials, password: "not-the-password" }).expect(401);
  await auth("login", "https://sc-boss-appointments.onrender.com").send(credentials).expect(403);

  const signIn = () => auth("login").send(credentials).expect(204);
  const response = await signIn();
  const [header] = response.headers["set-cookie"];
  assert.match(header, /^__Secure-sc_boss_owner=[A-Za-z0-9_-]{43};/);
  for (const attribute of ["Max-Age=604800", "HttpOnly", "Secure", "SameSite=Strict", `Path=${base}/owner`]) {
    assert.ok(header.split("; ").includes(attribute));
  }
  const sessionCookie = header.split(";")[0];
  const settingsWith = (value) => api.get(`${base}/owner/settings`).set("Cookie", value);
  await settingsWith(sessionCookie).expect(200);
  await settingsWith(sessionCookie).expect(200);
  await api.patch(`${base}/owner/settings`).set("Cookie", sessionCookie)
    .set("Origin", "https://unrelated.example").send({ accepting: true }).expect(403);
  await api.patch(`${base}/owner/settings`).set("Cookie", sessionCookie)
    .set("Origin", origin).send({ accepting: false }).expect(200);
  await auth("logout").set("Cookie", sessionCookie).expect(204);
  await settingsWith(sessionCookie).expect(401);

  const fresh = (await signIn()).headers["set-cookie"][0].split(";")[0];
  const { rows: [stored] } = await db.query(`
    SELECT octet_length(token_hash) AS hash_bytes,
           extract(epoch FROM (expires_at - now()))::int AS seconds_left
    FROM boss_appointments.owner_sessions
  `);
  assert.equal(stored.hash_bytes, 32);
  assert.ok(stored.seconds_left > 604790 && stored.seconds_left <= 604800);
  await db.query("UPDATE boss_appointments.owner_sessions SET expires_at = now() - interval '1 second'");
  await settingsWith(fresh).expect(401);
});
