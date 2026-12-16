"use strict";

const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");
const request = require("supertest");
const { loadConfig } = require("../config");
const { createApp } = require("../server");
const { calendarFixture } = require("./boss-appointments-google.fixture");
const { createBossAppointmentsGoogleClient } = require("../services/bossAppointmentsGoogleClient");
const { appointmentMessage } = require("../services/bossAppointmentsLineMessage");

const databaseUrl = process.env.BOSS_APPOINTMENTS_TEST_DATABASE_URL;
const base = "/api/boss-appointments";

test("LINE confirmation titles match the selected departments", () => {
  const details = { date: "2026-12-18", start: "14:30", end: "15:00" };
  const cases = [
    [["invoice_submission"], "นัดพบฝ่ายบัญชี"],
    [["product_presentation"], "นัดพบฝ่ายจัดซื้อ"],
    [["invoice_submission", "product_presentation"], "นัดพบฝ่ายจัดซื้อและบัญชี"],
    [["product_presentation", "invoice_submission"], "นัดพบฝ่ายจัดซื้อและบัญชี"],
    [[], "นัดหมายกับเอสซี กรุ๊ป"],
  ];
  for (const [purposes, title] of cases) {
    const message = appointmentMessage("confirmed", { ...details, purposes }, "");
    assert.equal(message.contents.body.contents[0].contents[0].text, title);
    assert.ok(message.altText.startsWith(`ยืนยันนัดหมายแล้ว · ${title} · `));
  }
});

test("only the approved calendar receives booking details, with no visitor contact fields", async () => {
  const mock = calendarFixture({});
  const client = detailsCalendarId => createBossAppointmentsGoogleClient({
    writeCalendarId: mock.writeCalendar, detailsCalendarId,
  }, mock.fetch);
  const job = {
    calendar_id: mock.writeCalendar, booking_id: randomUUID(), event_id: "event1",
    company: "เอ & บี", visitor_name: "คุณทดสอบ", phone: "0800000000", contact_email: "person@example.test",
    purposes: [], start: "2026-12-16T10:30", end: "2026-12-16T11:00",
  };
  const privateEvent = await client(mock.readCalendar).insert(job);
  assert.equal(privateEvent.visibility, "private");
  assert.equal(privateEvent.summary, "นัดพบหัวหน้า");
  assert.equal(privateEvent.description, undefined);
  const event = await client(mock.writeCalendar).insert({ ...job, event_id: "event2" });
  assert.equal(event.visibility, "default");
  assert.equal(event.summary, "เอ & บี · คุณทดสอบ");
  assert.match(event.description, /เอ &amp; บี/);
  assert.match(event.description, /จุดประสงค์ · ไม่ระบุ/);
  assert.ok(!JSON.stringify(event).includes(job.phone));
  assert.ok(!JSON.stringify(event).includes(job.contact_email));
  assert.equal(event.attendees, undefined);

  const move = { ...job, start: "2026-12-17T10:30", end: "2026-12-17T11:00" };
  const upgraded = await client(mock.writeCalendar).reschedule(move, privateEvent, false);
  assert.equal(upgraded.summary, event.summary);
  assert.equal(upgraded.visibility, "default");
  assert.equal(upgraded.extendedProperties.private.scBossBookingId, job.booking_id);
  const foreignGuest = { ...privateEvent, attendees: [{ email: "unrelated@example.test" }] };
  mock.unexpectedGuest = true;
  mock.events.set(job.event_id, foreignGuest);
  const restricted = await client(mock.writeCalendar).reschedule(move, foreignGuest, false);
  assert.equal(restricted.visibility, "private");
  assert.equal(restricted.description, undefined);
});

test("LINE owner access requires exactly two distinct configured accounts, never notification recipients", () => {
  const first = "U" + "a".repeat(32);
  const other = "U" + "b".repeat(32);
  const third = "U" + "c".repeat(32);
  const ids = value => loadConfig({
    BOSS_APPOINTMENTS_LINE_ADMIN_IDS: first,
    BOSS_APPOINTMENTS_LINE_OWNER_IDS: value,
  }).bossAppointmentsLine.ownerIds;
  for (const bad of [undefined, "", first, `${first},${first}`, `${first},?`, `${first},${other},${third}`]) {
    assert.deepEqual(ids(bad), []);
  }
  assert.deepEqual(ids(`${first}, ${other}`), [first, other]);
});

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
  const googleMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/003_google_calendar_outbox.sql"), "utf8");
  const sharedSlotsMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/004_allow_shared_appointment_slots.sql"), "utf8");
  const purposesMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/005_add_booking_purposes.sql"), "utf8");
  const lineMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/006_add_line_bookings.sql"), "utf8");
  const webLineMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/011_allow_line_alerts_for_web_bookings.sql"), "utf8");
  const todayMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/007_scope_accepting_to_today.sql"), "utf8");
  const batchMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/008_add_booking_batches.sql"), "utf8");
  const contactMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/009_add_booking_contact_email.sql"), "utf8");
  const oneDayMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/010_add_today_booking_hours.sql"), "utf8");
  const rescheduleMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/012_add_appointment_rescheduling.sql"), "utf8");
  const archiveMigration = readFileSync(resolve(__dirname, "../../sql/boss-appointments/013_archive_test_bookings.sql"), "utf8");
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
    await assert.rejects(otherClient.query(googleMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(sharedSlotsMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(purposesMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(todayMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(batchMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(contactMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(webLineMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(oneDayMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(rescheduleMigration), /requires database boss_appointments/);
    await otherClient.query("ROLLBACK");
    await assert.rejects(otherClient.query(archiveMigration), /requires database boss_appointments/);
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
  await db.query(sharedSlotsMigration);
  await db.query(todayMigration);
  const { rows: [legacyBooking] } = await db.query(`
    INSERT INTO boss_appointments.bookings (starts_at, visitor_name, company, phone)
    VALUES ('2000-01-01 09:00', 'Legacy visitor', 'Fixture Company', '0800000000')
    RETURNING id
  `);
  await db.query(purposesMigration);
  await db.query(batchMigration);
  await db.query(batchMigration);
  await db.query(contactMigration);
  await db.query(contactMigration);
  await db.query(oneDayMigration);
  await db.query(oneDayMigration);
  await db.query(rescheduleMigration);
  await db.query(rescheduleMigration);
  await db.query(archiveMigration);
  await db.query(archiveMigration);
  const { rows: [migratedBooking] } = await db.query(
    "SELECT purposes, batch_id FROM boss_appointments.bookings WHERE id = $1", [legacyBooking.id],
  );
  assert.deepEqual(migratedBooking.purposes, []);
  assert.equal(migratedBooking.batch_id, null);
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
    .expect("Content-Security-Policy", /frame-src https:\/\/calendar\.google\.com(?:;|$)/)
    .expect(200, /autocomplete="current-password"/);
  const owner = (method, path) => api[method](`${base}/owner${path}`).set("Authorization", `Bearer ${token}`);
  const status = (await api.get(base).expect(200)).body;
  assert.deepEqual(Object.keys(status).sort(), ["accepting", "first_date", "last_date", "timezone"]);
  assert.equal(status.timezone, "Asia/Bangkok");
  assert.equal(status.accepting, true);
  assert.equal((await owner("get", "/settings").expect(200)).body.accepting, false);
  const today = Date.parse(`${status.first_date}T00:00:00Z`);
  const nextDay = new Date(today + 86_400_000);
  const date = nextDay.toISOString().slice(0, 10);
  const until = new Date(today + 2 * 86_400_000).toISOString().slice(0, 10);
  const weekday = nextDay.getUTCDay() || 7;
  const slots = () => api.get(`${base}/slots`).query({ date });
  const calendar = () => owner("get", "/calendar").query({ from: date, until });
  const booking = { date, name: "ผู้แทนทดสอบ", company: "บริษัททดสอบ", phone: "+66 80000-0123" };
  const todayBooking = { ...booking, date: status.first_date };
  const reserve = (time, visitor = booking) => api.post(`${base}/bookings`).send({ ...visitor, time });

  await api.get(`${base}/owner/calendar`).query({ from: date, until }).expect(401);
  await api.patch(`${base}/owner/settings`).send({ accepting: true }).expect(401);
  await reserve("09:00", todayBooking).expect(403);
  await api.get(`${base}/slots`).query({ date: todayBooking.date }).expect(403);
  assert.deepEqual((await slots().expect(200)).body.times, []);
  const weekly_hours = [{ weekday, start: "09:00", end: "11:00" }];
  const enabledWithoutSchedule = await owner("patch", "/settings").send({ weekly_hours, accepting: true }).expect(200);
  assert.equal(enabledWithoutSchedule.body.today_availability, "no_schedule");
  await db.query(migration);
  const saved = (await owner("get", "/settings").expect(200)).body;
  assert.equal(saved.accepting, true);
  assert.equal(saved.today_availability, "no_schedule");
  assert.deepEqual(saved.weekly_hours, weekly_hours);
  assert.deepEqual((await api.get(`${base}/slots`).query({ date: todayBooking.date }).expect(200)).body.times, []);
  const available = (await slots().expect(200)).body;
  assert.deepEqual(available, { times: ["09:00", "09:30", "10:00", "10:30"] });

  const overrideHours = { start: "00:00", end: "24:00" };
  const todayHours = { weekday: new Date(today).getUTCDay() || 7, ...overrideHours };
  const todaySlots = () => api.get(`${base}/slots`).query({ date: todayBooking.date });
  const overrideToday = (body = {}) => owner("put", "/settings/today-hours")
    .send({ date: todayBooking.date, ...overrideHours, ...body });
  const enabledToday = await owner("patch", "/settings").send({ weekly_hours: [todayHours, ...weekly_hours] }).expect(200);
  const bookableToday = (await todaySlots().expect(200)).body.times;
  assert.equal(enabledToday.body.today_availability, bookableToday.length ? "open" : "no_slots");
  const wholeDayBlock = await owner("post", "/blocks").send({
    start: `${todayBooking.date}T00:00`, end: `${date}T00:00`,
  }).expect(201);
  assert.equal((await owner("get", "/settings").expect(200)).body.today_availability, "no_slots");
  await todaySlots().expect(200, { times: [] });
  await overrideToday().expect(409);
  assert.equal((await owner("get", "/settings").expect(200)).body.today_override, null);
  await owner("delete", `/blocks/${wholeDayBlock.body.id}`).expect(204);
  const closedToday = await owner("patch", "/settings").send({ accepting: false }).expect(200);
  assert.equal(closedToday.body.today_availability, "closed");

  await api.get(`${base}/slots`).query({ date: "2026-02-30" }).expect(400);
  await owner("patch", "/settings").send({ weekly_hours }).expect(200);
  await todaySlots().expect(403);
  await api.put(`${base}/owner/settings/today-hours`).send({ date: todayBooking.date, ...overrideHours }).expect(401);
  await overrideToday({ date }).expect(409);
  await overrideToday({ start: "10:01", end: "10:30" }).expect(400);

  if (bookableToday.length) {
    const opened = (await overrideToday().expect(200)).body;
    assert.equal(opened.today_availability, "open");
    assert.deepEqual(opened.today_override, overrideHours);
    assert.deepEqual(opened.weekly_hours, weekly_hours);
    const { times: specialTimes } = (await todaySlots().expect(200)).body;
    assert.ok(specialTimes.length > 0);
    await api.post(`${base}/bookings`).set("X-Forwarded-For", "198.51.100.45, 172.64.0.1")
      .send({ ...todayBooking, time: specialTimes.at(-1) }).expect(201);
    assert.deepEqual((await slots().expect(200)).body, available);

    await owner("patch", "/settings").send({ accepting: false }).expect(200);
    await todaySlots().expect(403);
    assert.deepEqual((await slots().expect(200)).body, available);
    await owner("patch", "/settings").send({ accepting: true }).expect(200);
    assert.ok((await todaySlots().expect(200)).body.times.length > 0);

    await db.query("UPDATE boss_appointments.settings SET today_override_on = $1::date - 1", [todayBooking.date]);
    await todaySlots().expect(200, { times: [] });
    assert.equal((await owner("get", "/settings").expect(200)).body.today_availability, "no_schedule");
    await owner("patch", "/settings").send({ accepting: false }).expect(200);
  }

  assert.deepEqual((await slots().expect(200)).body, available);
  const nextWeek = new Date(today + 8 * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual((await api.get(`${base}/slots`).query({ date: nextWeek }).expect(200)).body, available);

  for (const purposes of ["invoice_submission", ["other"], ["invoice_submission", "invoice_submission"]]) {
    await api.post(`${base}/bookings`)
      .set("X-Forwarded-For", "198.51.100.44, 172.64.0.1")
      .send({ ...booking, time: "09:00", purposes }).expect(400);
  }
  const purposes = ["invoice_submission", "product_presentation"];
  const secondVisitor = { ...booking, name: "ผู้แทนคนที่สอง", phone: "0800000042", purposes: ["product_presentation"] };
  const concurrent = await Promise.all([
    reserve("09:00", { ...booking, purposes }).expect(201),
    reserve("09:00", secondVisitor).expect(201),
  ]);
  for (const reply of concurrent) {
    assert.deepEqual(reply.body, { date, start: "09:00", end: "09:30" });
  }
  assert.deepEqual((await slots().expect(200)).body, available);
  await db.query(sharedSlotsMigration);
  await db.query(migration);
  await db.query(purposesMigration);

  const firstCalendar = (await calendar().expect(200)).body;
  assert.equal(firstCalendar.bookings.length, 2);
  const savedBooking = firstCalendar.bookings.find(entry => entry.name === booking.name);
  const secondBooking = firstCalendar.bookings.find(entry => entry.name === secondVisitor.name);
  assert.equal(savedBooking.phone, "+66800000123");
  assert.deepEqual(savedBooking.purposes, purposes);
  assert.deepEqual(secondBooking.purposes, secondVisitor.purposes);
  assert.notEqual(savedBooking.id, secondBooking.id);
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
  await reserve("09:15").expect(409);
  assert.equal((await calendar().expect(200)).body.bookings.length, 2);
  await owner("delete", `/blocks/${block.id}`).expect(204);
  await owner("post", `/bookings/${savedBooking.id}/cancel`).expect(204);
  await owner("post", `/bookings/${savedBooking.id}/cancel`).expect(204);
  assert.deepEqual((await calendar().expect(200)).body.bookings.map(entry => entry.id), [secondBooking.id]);
  await owner("post", `/bookings/${secondBooking.id}/cancel`).expect(204);
  assert.deepEqual((await calendar().expect(200)).body, { bookings: [], blocks: [] });
  assert.deepEqual((await slots().expect(200)).body.times, ["09:15", "09:45", "10:15"]);
  const batch = { ...booking, times: ["10:15", "09:15"], requestId: randomUUID(), purposes };
  const postBatch = (data) => api.post(`${base}/bookings`)
    .set("X-Forwarded-For", "198.51.100.117, 172.64.0.1").send(data);
  await postBatch({ ...batch, times: ["09:15", "10:55"] }).expect(409);
  await postBatch({ ...batch, times: ["09:15", "09:15"] }).expect(400);
  assert.deepEqual((await calendar().expect(200)).body.bookings, []);
  await postBatch({ ...batch, date: todayBooking.date }).expect(403);
  const [firstBatch, replayedBatch] = await Promise.all([
    postBatch(batch).expect(201),
    postBatch({ ...batch, times: [...batch.times].reverse() }).expect(201),
  ]);
  assert.deepEqual(firstBatch.body, {
    date, slots: [{ start: "09:15", end: "09:45" }, { start: "10:15", end: "10:45" }],
  });
  assert.deepEqual(replayedBatch.body, firstBatch.body);
  await postBatch({ ...batch, times: ["09:45"] }).expect(409);
  const batchBookings = (await calendar().expect(200)).body.bookings;
  assert.deepEqual(batchBookings.map(entry => entry.start.slice(11)), ["09:15", "10:15"]);
  for (const entry of batchBookings) {
    assert.deepEqual(entry.purposes, purposes);
    await owner("post", `/bookings/${entry.id}/cancel`).expect(204);
  }
  await postBatch(batch).expect(409);
  await reserve("09:15", todayBooking).expect(403);
  await owner("patch", "/settings").send({ accepting: true }).expect(200);
  await api.get(`${base}/slots`).query({ date: todayBooking.date }).expect(200);
  await owner("patch", "/settings").send({ accepting: false }).expect(200);
  await db.query("UPDATE boss_appointments.settings SET accepting_set_on = $1::date - 1", [todayBooking.date]);
  await db.query(todayMigration);
  const reopened = (await owner("get", "/settings").expect(200)).body;
  assert.equal(reopened.accepting, true);
  assert.deepEqual(reopened.weekly_hours, [{ weekday, start: "09:15", end: "11:00" }]);
  await api.get(`${base}/slots`).query({ date: todayBooking.date }).expect(200);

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
  const shortResponse = await auth("login").send({ ...credentials, remember: false }).expect(204);
  assert.ok(!shortResponse.headers["set-cookie"][0].includes("Max-Age="));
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

  await t.test("LINE owner sessions are scoped to the verified pair and separate from browser sessions", async archiveTest => {
    const staff = ["a", "b", "c"].map(digit => "U" + digit.repeat(32));
    const access = "fixture-owner-access-token-";
    const makeClient = ids => {
      const service = createApp({
        config: loadConfig({
          BOSS_APPOINTMENTS_OWNER_TOKEN: token, BOSS_APPOINTMENTS_DATABASE_URL: runtimeUrl.href,
          BOSS_APPOINTMENTS_LINE_ENABLED: "true", BOSS_APPOINTMENTS_LINE_LOGIN_CHANNEL_ID: "2013130047",
          BOSS_APPOINTMENTS_LINE_ACCESS_TOKEN: "fixture-bot", BOSS_APPOINTMENTS_LINE_ADMIN_IDS: staff[0],
          BOSS_APPOINTMENTS_LINE_OWNER_IDS: ids,
          BOSS_APPOINTMENTS_LINE_ARCHIVE_ADMIN_ID: staff[0],
        }),
        db: legacyDb,
        bossAppointmentsLineFetch: async (url, options) => {
          const target = new URL(url);
          if (target.pathname === "/oauth2/v2.1/verify") {
            const input = target.searchParams.get("access_token");
            if (!input.startsWith(access)) return new Response(null, { status: 400 });
            return Response.json({
              client_id: input.endsWith("wrong") ? "111111" : "2013130047",
              expires_in: input.endsWith("expired") ? 0 : 3600,
              scope: input.endsWith("scope") ? "openid" : "profile",
            });
          }
          assert.equal(target.pathname, "/v2/profile");
          return Response.json({ userId: staff[Number(options.headers.Authorization.slice(-1))] });
        },
      });
      t.after(() => service.bossAppointmentsDb.end());
      return request(service.app);
    };
    const client = makeClient(staff.slice(0, 2).join(","));
    const attempt = (payload, source = origin) => client.post(`${base}/owner/auth/line`)
      .set("Origin", source).send(payload);
    await client.get("/boss-appointments/owner/line/").expect(200, /id="line-gate"/)
      .expect("Content-Security-Policy", /static\.line-scdn\.net\/liff/);
    await client.get("/boss-appointments/owner/").expect("Content-Security-Policy", /script-src 'self';/);
    await auth("line").send({ accessToken: access + "0" }).expect(404);
    await attempt({ userId: staff[0] }).expect(401);
    await attempt({ accessToken: access + "0" }, "https://sc-boss-appointments.onrender.com").expect(403);
    for (const suffix of ["wrong", "expired", "scope"]) {
      await attempt({ accessToken: access + suffix }).expect(401);
    }
    await attempt({ accessToken: access + "2", userId: staff[0] }).expect(401);
    await attempt({ accessToken: access + "2" }).expect(403);
    const webCookie = (await signIn()).headers["set-cookie"][0].split(";")[0];
    const settings = (app, key) => app.get(`${base}/owner/settings`).set("Authorization", "LineSession " + key);
    await settings(client, webCookie.split("=")[1]).set("Cookie", webCookie).expect(401);
    const archivePath = `${base}/owner/test-archive`;
    await client.get(archivePath).expect(401);
    await client.get(archivePath).set("Cookie", webCookie).expect(404);
    const { rows: [archived] } = await db.query(`
      INSERT INTO boss_appointments.bookings
        (starts_at, visitor_name, company, phone, canceled_at, test_archived_at)
      VALUES ($1::date + time '12:00', 'Archive fixture', 'Fixture Company', '0000000000', now(), now())
      RETURNING id
    `, [date]);
    archiveTest.after(() => db.query("DELETE FROM boss_appointments.bookings WHERE id = $1", [archived.id]));
    const rotated = makeClient(staff.slice(1).join(","));
    for (const index of [0, 1]) {
      const response = await attempt({ accessToken: access + index }).expect(200);
      assert.equal(response.headers["set-cookie"], undefined);
      assert.match(response.headers["cache-control"], /no-store/);
      const { session } = response.body;
      assert.match(session, /^[\w-]{43}$/);
      const settingsResult = await settings(client, session).expect(200);
      assert.equal(Boolean(settingsResult.body.can_view_test_archive), index === 0);
      const header = "LineSession " + session;
      const calendar = await client.get(`${base}/owner/calendar`).query({ from: date, until })
        .set("Authorization", header).expect(200);
      assert.ok(!calendar.body.bookings.some(booking => booking.id === archived.id));
      const detailsPath = `${base}/owner/bookings/${archived.id}`;
      await client.get(detailsPath).set("Authorization", header).expect(404);
      await client.post(detailsPath + "/cancel").set("Authorization", header).set("Origin", origin).expect(404);
      const archive = await client.get(archivePath).set("Authorization", header).expect(index === 0 ? 200 : 404);
      if (index === 0) {
        assert.deepEqual(archive.body.bookings.map(booking => booking.name), ["Archive fixture"]);
        assert.ok(!Object.hasOwn(archive.body.bookings[0], "phone"));
      }
      await settings(rotated, session).expect(401);
      await settingsWith("__Secure-sc_boss_owner=" + session).expect(401);
      const write = () => client.patch(`${base}/owner/settings`).set("Authorization", "LineSession " + session);
      await write().send({ accepting: false }).expect(403);
      await write().set("Origin", origin).send({ accepting: false }).expect(200);
      await client.post(`${base}/owner/auth/logout`).set("Origin", origin)
        .set("Authorization", "LineSession " + session).expect(204);
      await settings(client, session).expect(401);
      await settingsWith(webCookie).expect(200);
    }
  });

  await t.test("Google uses the dedicated transactional outbox and never changes public availability", async () => {
    // The disabled app can run before the new migration exists.
    assert.equal((await db.query("SELECT to_regclass('boss_appointments.google_outbox') AS table_name")).rows[0].table_name, null);
    await db.query(googleMigration);
    const mock = calendarFixture({ date, until });
    const withGoogle = createApp({
      config: {
        ...config,
        bossAppointmentsGoogle: {
          enabled: true, clientId: "fixture-client", clientSecret: "fixture-secret", refreshToken: "fixture-refresh",
          writeCalendarId: mock.writeCalendar, readCalendarIds: [mock.writeCalendar, mock.readCalendar],
        },
      },
      db: legacyDb,
      bossAppointmentsGoogleFetch: mock.fetch,
    });
    t.after(() => withGoogle.bossAppointmentsDb.end());
    const worker = withGoogle.bossAppointmentsGoogle;
    const syncedApi = request(withGoogle.app);
    const session = (await signIn()).headers["set-cookie"][0].split(";")[0];
    const manage = (method, path) => syncedApi[method](`${base}/owner${path}`)
      .set("Cookie", session).set("Origin", origin);
    const view = () => manage("get", "/calendar").query({ from: date, until });
    const book = (time) => syncedApi.post(`${base}/bookings`).send({ ...booking, time });
    const cancel = (id) => manage("post", `/bookings/${id}/cancel`).expect(204);
    const jobs = async () => (await db.query("SELECT * FROM boss_appointments.google_outbox ORDER BY event_id")).rows;
    const due = () => db.query("UPDATE boss_appointments.google_outbox SET next_attempt_at = now()");
    const state = async (id) => (await jobs()).find(row => row.booking_id === id);
    const idAt = async (start) => (await view().expect(200)).body.bookings.find(row => row.start.endsWith(start)).id;

    await manage("patch", "/settings").send({ accepting: true, weekly_hours }).expect(200);
    assert.deepEqual((await syncedApi.get(`${base}/slots`).query({ date }).expect(200)).body,
      { times: ["09:00", "09:30", "10:00", "10:30"] });
    const publicStatus = (await syncedApi.get(base).expect(200)).body;
    assert.deepEqual(Object.keys(publicStatus).sort(), ["accepting", "first_date", "last_date", "timezone"]);
    await syncedApi.get(`${base}/owner/calendar`).query({ from: date, until }).expect(401);
    assert.equal(mock.calls, 0);
    assert.deepEqual(await jobs(), []);

    const response = await book("09:00").expect(201);
    assert.deepEqual(response.body, { date, start: "09:00", end: "09:30" });
    assert.equal(mock.calls, 0, "HTTP booking commits without waiting for Google");
    const [firstJob] = await jobs();
    assert.match(firstJob.event_id, /^[0-9a-v]{5,1024}$/);
    mock.failAfterInsert = true;
    assert.equal(await worker.workOnce(), true);
    assert.equal((await state(firstJob.booking_id)).state, "retrying");
    assert.equal(mock.events.size, 1);
    await due();
    assert.equal(await worker.workOnce(), true);
    assert.equal((await state(firstJob.booking_id)).state, "synced");
    assert.equal(mock.inserts, 1, "a lost response discovers the existing event");
    const [written] = mock.events.values();
    assert.equal(written.summary, "นัดพบหัวหน้า");
    assert.equal(written.visibility, "private");
    assert.equal(written.start.dateTime, `${date}T09:00:00+07:00`);
    assert.equal(written.end.timeZone, "Asia/Bangkok");
    assert.ok(!JSON.stringify(written).includes(booking.phone));
    assert.ok(!Object.hasOwn(written, "attendees"));

    const combined = (await view().expect(200)).body;
    assert.equal(combined.google_sync.read_status, "ok");
    assert.equal(combined.google_calendar_id, mock.writeCalendar);
    assert.equal(combined.bookings.length, 1);
    assert.equal(combined.bookings[0].source, "web");
    assert.deepEqual(combined.bookings[0].purposes, []);
    assert.deepEqual(combined.google_events, [
      { source: "google", title: "Fixture all day", start: date, end: until, all_day: true },
      { source: "google", title: "Fixture UTC event", start: `${date}T09:00`, end: `${date}T09:30`, all_day: false },
    ]);
    assert.equal(mock.tokenRefreshes, 1);
    assert.ok(mock.paged);

    // Reconcile an existing event canceled with the feature disabled; no old bookings were backfilled.
    await api.post(`${base}/owner/bookings/${firstJob.booking_id}/cancel`).set("Cookie", session).set("Origin", origin).expect(204);
    assert.equal((await state(firstJob.booking_id)).desired_present, true);
    assert.equal(await worker.workOnce(), true);
    assert.equal(mock.events.size, 0);
    assert.equal(mock.deletes, 1);
    await cancel(firstJob.booking_id);
    assert.equal(await worker.workOnce(), false);

    // Cancel before a job starts, while provider access is unavailable.
    await book("09:30").expect(201);
    const earlyId = await idAt("09:30");
    mock.providerStatus = 503;
    const outage = (await view().expect(200)).body;
    assert.equal(outage.google_sync.read_status, "unavailable");
    assert.equal(outage.bookings.length, 1);
    await cancel(earlyId);
    assert.equal(await worker.workOnce(), true);
    assert.equal(mock.inserts, 1);
    mock.providerStatus = 403;
    assert.equal((await view().expect(200)).body.google_sync.read_status, "authorization");
    mock.providerStatus = 0;

    // Cancel while a create request is in flight. Another worker cannot claim concurrently.
    await book("10:00").expect(201);
    const raceId = await idAt("10:00");
    const insert = mock.holdInsert();
    const running = worker.workOnce();
    try {
      await insert.started;
      assert.equal(await worker.workOnce(), false);
      await cancel(raceId);
    } finally {
      insert.release();
      await running;
    }
    assert.equal((await state(raceId)).state, "pending");
    const stop = worker.startWorker({ intervalMs: 10 });
    await stop();
    assert.equal((await state(raceId)).state, "synced");
    assert.equal(mock.events.size, 0);
    assert.equal(mock.deletes, 2);

    // A temporarily absent event must not close a cancellation after an uncertain create.
    await book("09:00").expect(201);
    const lateId = await idAt("09:00");
    const lateEvent = (await state(lateId)).event_id;
    mock.failAfterInsert = true;
    await worker.workOnce();
    await cancel(lateId);
    mock.hiddenEvents.add(lateEvent);
    await worker.workOnce();
    assert.equal((await state(lateId)).last_error, "awaiting_insert_settlement");
    mock.hiddenEvents.delete(lateEvent);
    await due();
    await worker.workOnce();
    assert.equal((await state(lateId)).state, "synced");
    assert.equal(mock.deletes, 3);

    // On a conflicting event ID, never update or delete an event without matching provenance.
    await book("10:30").expect(201);
    const collisionId = await idAt("10:30");
    const collision = await state(collisionId);
    mock.events.set(collision.event_id, { id: collision.event_id, status: "confirmed", etag: '"foreign"' });
    assert.equal(await worker.workOnce(), true);
    assert.equal((await state(collisionId)).state, "blocked");
    await cancel(collisionId);
    await worker.workOnce();
    assert.equal(mock.deletes, 3);
    assert.ok(mock.events.has(collision.event_id));
    assert.deepEqual((await syncedApi.get(`${base}/slots`).query({ date }).expect(200)).body,
      { times: ["09:00", "09:30", "10:00", "10:30"] });

    await Promise.all([
      book("09:00").expect(201),
      syncedApi.post(`${base}/bookings`).send({ ...secondVisitor, time: "09:00" }).expect(201),
    ]);
    const sharedBookings = (await view().expect(200)).body.bookings;
    assert.equal(sharedBookings.length, 2);
    const [firstShared, secondShared] = await Promise.all(sharedBookings.map(entry => state(entry.id)));
    assert.notEqual(firstShared.event_id, secondShared.event_id);
    assert.equal(await worker.workOnce(), true);
    assert.equal(await worker.workOnce(), true);
    await cancel(firstShared.booking_id);
    assert.equal(await worker.workOnce(), true);
    assert.equal(mock.events.has(firstShared.event_id), false);
    assert.equal(mock.events.has(secondShared.event_id), true);

    const multiRequest = { ...booking, times: ["09:00", "09:30"], requestId: randomUUID() };
    const bookMultiple = () => syncedApi.post(`${base}/bookings`)
      .set("X-Forwarded-For", "198.51.100.118, 172.64.0.1").send(multiRequest);
    await bookMultiple().expect(201);
    await bookMultiple().expect(201);
    const { rows: batchJobs } = await db.query(`
      SELECT o.event_id FROM boss_appointments.bookings b
      JOIN boss_appointments.google_outbox o ON o.booking_id = b.id
      WHERE b.batch_id = $1 ORDER BY b.starts_at
    `, [multiRequest.requestId]);
    assert.equal(batchJobs.length, 2);
    await worker.workOnce();
    await worker.workOnce();
    assert.deepEqual(batchJobs.map(row => mock.events.get(row.event_id)?.start.dateTime), [
      `${date}T09:00:00+07:00`, `${date}T09:30:00+07:00`,
    ]);
  });

  await t.test("LINE identifies the booker and queues confirmation and cancellation once per recipient", async () => {
    await db.query(lineMigration);
    await db.query(lineMigration);
    await db.query(webLineMigration);
    await db.query(webLineMigration);
    const loginChannel = "2013130047";
    const booker = "U" + "1".repeat(32);
    const head = "U" + "2".repeat(32);
    const lineToken = "fixture-line-id-token-only";
    const accessToken = "fixture-line-access-token-only";
    let profilesRequested = 0;
    const outgoing = [];
    const acceptedKeys = new Set();
    const inviteCalendar = calendarFixture({ date, until });
    const lineApp = createApp({
      config: loadConfig({
        BOSS_APPOINTMENTS_OWNER_TOKEN: token,
        BOSS_APPOINTMENTS_DATABASE_URL: runtimeUrl.href,
        BOSS_APPOINTMENTS_LINE_ENABLED: "true",
        BOSS_APPOINTMENTS_LINE_LOGIN_CHANNEL_ID: loginChannel,
        BOSS_APPOINTMENTS_LINE_ACCESS_TOKEN: "fixture-access-token",
        BOSS_APPOINTMENTS_LINE_ADMIN_IDS: `${head},${booker}`,
        BOSS_APPOINTMENTS_GOOGLE_ENABLED: "true",
        BOSS_APPOINTMENTS_GOOGLE_CLIENT_ID: "fixture-client",
        BOSS_APPOINTMENTS_GOOGLE_CLIENT_SECRET: "fixture-secret",
        BOSS_APPOINTMENTS_GOOGLE_REFRESH_TOKEN: "fixture-refresh",
        BOSS_APPOINTMENTS_GOOGLE_READ_CALENDAR_IDS: inviteCalendar.writeCalendar,
        BOSS_APPOINTMENTS_GOOGLE_WRITE_CALENDAR_ID: inviteCalendar.writeCalendar,
        BOSS_APPOINTMENTS_GOOGLE_DETAILS_CALENDAR_ID: inviteCalendar.writeCalendar,
        TRUST_PROXY: "true",
      }),
      db: legacyDb,
      bossAppointmentsGoogleFetch: inviteCalendar.fetch,
      bossAppointmentsLineFetch: async (url, options) => {
        const target = new URL(url);
        if (target.pathname.endsWith("/verify")) {
          if (options.method === "POST") {
            assert.equal(options.body.get("client_id"), loginChannel);
            if (options.body.get("id_token") !== lineToken) return new Response(null, { status: 400 });
            return Response.json({ iss: "https://access.line.me", sub: booker, aud: loginChannel });
          }
          const access = target.searchParams.get("access_token");
          if (!access?.startsWith(accessToken)) return new Response(null, { status: 400 });
          return Response.json({
            client_id: access.endsWith("-wrong-channel") ? "99999999" : loginChannel,
            expires_in: access.endsWith("-expired") ? 0 : 3200,
            scope: access.endsWith("-no-profile") ? "openid" : "profile openid",
          });
        }
        if (target.pathname === "/v2/profile") {
          assert.ok([`Bearer ${accessToken}`, `Bearer ${accessToken}-other`].includes(options.headers.Authorization));
          profilesRequested += 1;
          return Response.json({ userId: options.headers.Authorization.endsWith("-other") ? head : booker });
        }
        assert.equal(url, "https://api.line.me/v2/bot/message/push");
        const key = options.headers["X-Line-Retry-Key"];
        if (acceptedKeys.has(key)) {
          return new Response(null, { status: 409, headers: { "X-Line-Accepted-Request-Id": "fixture" } });
        }
        acceptedKeys.add(key);
        outgoing.push(JSON.parse(options.body));
        if (outgoing.length === 1) throw new Error("Mock: response lost after acceptance");
        return new Response(null, { status: 200 });
      },
    });
    t.after(() => lineApp.bossAppointmentsDb.end());
    const lineApi = request(lineApp.app);
    const lineOwner = (method, path) => lineApi[method](`${base}/owner${path}`)
      .set("Authorization", `Bearer ${token}`).set("X-Forwarded-For", "198.51.100.222, 172.64.0.1");
    // The earlier owner-login tests replace bootstrap auth with a session. Reuse the
    // pre-login service settings directly through the fixture, and use the service
    // from the authorized app for the cancellation below.
    await db.query("UPDATE boss_appointments.settings SET accepting = true, weekly_hours = $1 WHERE singleton",
      [JSON.stringify([{ weekday, start: "12:00", end: "13:00" }])]);
    const payload = {
      ...booking, time: "12:00", purposes, idToken: lineToken, requestId: randomUUID(), userId: head,
    };
    const submit = (data) => lineApi.post(`${base}/line/bookings`)
      .set("X-Forwarded-For", "198.51.100.241, 172.64.0.1").send(data);
    await submit({ ...payload, idToken: "fixture-invalid-id-token" }).expect(401);
    await submit({ ...payload, purposes: [] }).expect(400);
    const first = await submit(payload).expect(201);
    const duplicate = await submit(payload).expect(201);
    assert.deepEqual(first.body, { date, start: "12:00", end: "12:30", line_notification: "queued" });
    assert.deepEqual(duplicate.body, first.body);
    const { rows: [association] } = await db.query("SELECT booking_id, user_id FROM boss_appointments.line_bookings");
    assert.equal(association.user_id, booker);
    const { rows: [queuedText] } = await db.query(
      "SELECT message FROM boss_appointments.line_outbox WHERE booking_id = $1 AND recipient = $2",
      [association.booking_id, booker],
    );
    assert.match(queuedText.message, /^คุณได้นัดหมายคุณทรงพล/);
    const worker = lineApp.bossAppointmentsLine;
    await worker.workOnce();
    await db.query("UPDATE boss_appointments.line_outbox SET next_attempt_at = statement_timestamp() WHERE state = 'pending'");
    await worker.workOnce();
    await worker.workOnce();
    assert.deepEqual(outgoing.map(message => message.to).sort(), [booker, head]);
    const [confirmation, staffCopy] = outgoing.find(message => message.to === booker).messages;
    assert.equal(confirmation.type, "flex");
    assert.match(confirmation.altText, /ยืนยันนัดหมายแล้ว.*12:00–12:30/);
    assert.equal(confirmation.contents.body.contents[0].contents[0].text, "นัดพบฝ่ายจัดซื้อและบัญชี");
    assert.equal(confirmation.contents.styles.header.backgroundColor, "#2511CB");
    const [wordmark] = confirmation.contents.header.contents;
    assert.equal(wordmark.type, "image");
    assert.equal(wordmark.url, "https://sc-boss-appointments.onrender.com/assets/scappo-wordmark-v1.png");
    assert.equal(wordmark.aspectRatio, "5:1");
    assert.equal(confirmation.contents.styles.body.backgroundColor, "#FFFFFF");
    assert.deepEqual(confirmation.contents.footer.contents[0].action, {
      type: "uri", label: "นัดหมายของฉัน", uri: "https://liff.line.me/2013130047-HyBtPDi5/?view=appointments",
    });
    assert.match(JSON.stringify(confirmation.contents.body), /วางบิล.*เสนอสินค้า/);
    const [notice] = outgoing.find(message => message.to === head).messages;
    assert.deepEqual(staffCopy, notice);
    assert.equal(notice.type, "flex");
    assert.match(notice.altText, /^มีนัดใหม่.*12:00–12:30/);
    assert.equal(notice.contents.body.contents[0].contents[0].text, `${booking.name} · ${booking.company}`);
    assert.match(JSON.stringify(notice.contents.body), /บริษัททดสอบ.*วางบิล.*เสนอสินค้า/);
    const ownerAction = notice.contents.footer.contents[0].action;
    assert.deepEqual(ownerAction, {
      type: "uri", label: "ดูนัดนี้",
      uri: `https://paasrtsm-project.onrender.com/boss-appointments/owner/#today?date=${date}&booking=${association.booking_id}`,
    });
    assert.equal(JSON.stringify(notice).includes(booking.phone), false);

    const login = await lineOwner("post", "/auth/login").set("Origin", "https://paasrtsm-project.onrender.com")
      .send(credentials).expect(204);
    const cookie = login.headers["set-cookie"][0].split(";")[0];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await lineOwner("post", `/bookings/${association.booking_id}/cancel`)
        .set("Origin", "https://paasrtsm-project.onrender.com").set("Cookie", cookie).expect(204);
    }
    await worker.workOnce();
    await worker.workOnce();
    assert.equal(outgoing.length, 4);
    const [cancellation] = outgoing.slice(2).find(message => message.to === booker).messages;
    assert.match(cancellation.altText, /ยกเลิกนัดแล้ว/);
    assert.equal(cancellation.contents.styles.header.backgroundColor, "#A31936");
    assert.deepEqual(cancellation.contents.header.contents[0], wordmark);
    assert.match(cancellation.contents.footer.contents[0].action.uri, /filter=history$/);
    const [staffCancellation] = outgoing.slice(2).find(message => message.to === head).messages;
    assert.match(staffCancellation.altText, /^ยกเลิกนัดแล้ว/);
    assert.equal(staffCancellation.contents.footer.contents[0].action.label, "ดูตารางนัด");

    const batchId = randomUUID();
    const { time: _time, idToken: _idToken, ...lineBooking } = payload;
    const multiRequest = { ...lineBooking, requestId: batchId, times: ["12:00", "12:30"], accessToken };
    for (const suffix of ["-wrong-channel", "-expired", "-no-profile"]) {
      await submit({ ...multiRequest, accessToken: accessToken + suffix }).expect(401);
    }
    await submit({ ...multiRequest, idToken: lineToken }).expect(400);
    assert.equal(profilesRequested, 0);
    const batchReply = await submit(multiRequest).expect(201);
    assert.deepEqual(batchReply.body, {
      date, slots: [{ start: "12:00", end: "12:30" }, { start: "12:30", end: "13:00" }],
      line_notification: "queued",
    });
    assert.deepEqual((await submit(multiRequest).expect(201)).body, batchReply.body);
    assert.equal(profilesRequested, 2);
    const { rows: [counts] } = await db.query(`
      SELECT count(DISTINCT l.booking_id)::int AS bookings, count(o.id)::int AS confirmations,
             bool_and(l.user_id = $2) AS verified_booker
      FROM boss_appointments.bookings b
      JOIN boss_appointments.line_bookings l ON l.booking_id = b.id
      JOIN boss_appointments.line_outbox o ON o.booking_id = b.id AND o.kind = 'confirmed'
      WHERE b.batch_id = $1
    `, [batchId, booker]);
    assert.deepEqual(counts, { bookings: 2, confirmations: 4, verified_booker: true });

    const myAppointments = (credentials) => lineApi.post(`${base}/line/my-appointments`)
      .set("X-Forwarded-For", "198.51.100.241, 172.64.0.1").send(credentials);
    await myAppointments({ userId: booker }).expect(400);
    await myAppointments({ accessToken: accessToken + "-wrong-channel" }).expect(401);
    const lastAppointmentDate = new Date(today - 86_400_000).toISOString().slice(0, 10);
    await db.query(`
      WITH past_booking AS (
        INSERT INTO boss_appointments.bookings (starts_at, visitor_name, company, phone, purposes)
        VALUES ($1::date + time '09:00', 'Fixture visitor', 'Fixture company', '0800000000', $2)
        RETURNING id
      )
      INSERT INTO boss_appointments.line_bookings (booking_id, user_id, request_id)
      SELECT id, $3, $4 FROM past_booking
    `, [lastAppointmentDate, purposes, booker, randomUUID()]);
    const own = await myAppointments({ accessToken, userId: head }).expect(200);
    assert.equal(own.headers["cache-control"], "private, no-store");
    assert.equal(own.body.calendar_invites, true);
    assert.deepEqual(own.body.appointments.map(({ id: _id, email_requested, ...booking }) => {
      assert.equal(email_requested, false);
      return booking;
    }), [
      { date, start: "12:00", end: "12:30", purposes, canceled: false, past: false },
      { date, start: "12:30", end: "13:00", purposes, canceled: false, past: false },
      { date, start: "12:00", end: "12:30", purposes, canceled: true, past: false },
      { date: lastAppointmentDate, start: "09:00", end: "09:30", purposes, canceled: false, past: true },
    ]);
    assert.deepEqual((await myAppointments({ accessToken: accessToken + "-other", userId: booker }).expect(200)).body,
      { appointments: [], calendar_invites: true });

    const [upcoming, , canceled, past] = own.body.appointments;
    const calendarWorker = lineApp.bossAppointmentsGoogle;
    const nextCalendarJob = async () => {
      await db.query("UPDATE boss_appointments.google_outbox SET next_attempt_at = '-infinity' WHERE booking_id = $1", [upcoming.id]);
      assert.equal(await calendarWorker.workOnce(), true);
    };
    await nextCalendarJob();
    assert.equal(inviteCalendar.inserts, 1);
    assert.equal(inviteCalendar.invites, 0);
    const invite = (id, body) => lineApi.post(`${base}/line/my-appointments/${id}/calendar-invite`)
      .set("X-Forwarded-For", "198.51.100.240, 172.64.0.1").send(body);
    const address = "visitor+book@example.test";
    await invite(upcoming.id, { accessToken, email: "visitor@example.test\nother@example.test" }).expect(400);
    await invite(upcoming.id, { accessToken: accessToken + "-other", userId: booker, email: address }).expect(404);
    await invite(canceled.id, { accessToken, email: address }).expect(409);
    await invite(past.id, { accessToken, email: address }).expect(409);
    const requested = await invite(upcoming.id, { accessToken, email: address }).expect(202);
    assert.deepEqual(requested.body, { email_requested: true });
    assert.equal(inviteCalendar.invites, 0);
    await invite(upcoming.id, { accessToken, email: address }).expect(202);
    await invite(upcoming.id, { accessToken, email: "different@example.test" }).expect(409);
    const saved = await myAppointments({ accessToken }).expect(200);
    assert.equal(saved.body.appointments[0].email_requested, true);
    assert.equal(JSON.stringify(saved.body).includes(address), false);
    const ownerView = await lineOwner("get", `/calendar?from=${date}&until=${until}`)
      .set("Cookie", cookie).expect(200);
    assert.equal(ownerView.body.bookings.find(item => item.id === upcoming.id).email, address);

    inviteCalendar.failAfterInvite = true;
    await nextCalendarJob();
    await nextCalendarJob();
    assert.equal(inviteCalendar.inserts, 1);
    assert.equal(inviteCalendar.invites, 1);
    const [event] = inviteCalendar.events.values();
    assert.deepEqual(event.attendees, [{ email: address }]);
    assert.equal(event.guestsCanSeeOtherGuests, false);
    assert.equal(event.guestsCanInviteOthers, false);
    assert.equal(event.visibility, "default");
    assert.equal(event.summary, "บริษัททดสอบ · ผู้แทนทดสอบ · วางบิล (บัญชี) · เสนอสินค้า (จัดซื้อ)");
    assert.match(event.description, /วางบิล \(บัญชี\) และ เสนอสินค้า \(จัดซื้อ\)/);
    assert.equal(event.location, "สำนักงาน เอสซี กรุ๊ป");
    assert.ok(!event.description.includes(address));
    assert.equal(JSON.stringify(event).includes(booking.phone), false);

    const slotsPath = `/bookings/${upcoming.id}/slots?date=${date}`;
    const authOrigin = "https://paasrtsm-project.onrender.com";
    await lineOwner("get", slotsPath).expect(401);
    const slots = await lineOwner("get", slotsPath).set("Cookie", cookie).expect(200);
    assert.ok(slots.body.times.includes("12:30"), "same-slot bookings remain allowed");
    const reschedule = (time) => lineOwner("post", `/bookings/${upcoming.id}/reschedule`)
      .set("Origin", authOrigin).set("Cookie", cookie).send({ date, time, expectedStart: `${date}T12:00` });
    await reschedule("03:00").expect(409);
    const moved = await reschedule("12:30").expect(200);
    assert.equal(moved.body.id, upcoming.id);
    assert.equal(moved.body.start, `${date}T12:30`);
    await reschedule("12:30").expect(200);
    await reschedule("13:00").expect(409);
    const movedList = await myAppointments({ accessToken }).expect(200);
    assert.equal(movedList.body.appointments.find(item => item.id === upcoming.id).start, "12:30");

    inviteCalendar.failAfterMove = true;
    await nextCalendarJob();
    await nextCalendarJob();
    const updatedEvent = inviteCalendar.events.get(event.id);
    assert.equal(inviteCalendar.inserts, 1);
    assert.equal(inviteCalendar.moves, 1, "a lost response never sends a second change");
    assert.equal(updatedEvent.start.dateTime, `${date}T12:30:00+07:00`);
    assert.deepEqual(updatedEvent.attendees, event.attendees);
    assert.equal(updatedEvent.visibility, "default");
    assert.equal(updatedEvent.summary, event.summary);
    assert.equal(updatedEvent.description, event.description);

    await db.query("UPDATE boss_appointments.line_outbox SET next_attempt_at = 'infinity' WHERE state = 'pending'");
    const firstChange = outgoing.length;
    await worker.workOnce();
    await worker.workOnce();
    const changes = outgoing.slice(firstChange);
    assert.deepEqual(changes.map(message => message.to).sort(), [booker, head]);
    for (const { messages } of changes) {
      for (const message of messages) {
        assert.match(message.altText, /เลื่อนนัด.*12:30–13:00/);
        assert.match(JSON.stringify(message.contents.body), /12:00–12:30/);
      }
    }
    await worker.workOnce();
    assert.equal(outgoing.length, firstChange + 2, "retrying the same move adds no LINE delivery");
    await lineOwner("post", `/bookings/${upcoming.id}/cancel`)
      .set("Origin", "https://paasrtsm-project.onrender.com").set("Cookie", cookie).expect(204);
    await nextCalendarJob();
    assert.equal(inviteCalendar.cancellations, 1);

    const webBooking = { ...booking, name: "Web Visitor for staff", time: "12:00", purposes };
    await lineApi.post(`${base}/bookings`).set("X-Forwarded-For", "198.51.100.242, 172.64.0.1")
      .send(webBooking).expect(201);
    const { rows: [webNotice] } = await db.query(`
      SELECT o.id, o.booking_id, o.recipient
      FROM boss_appointments.line_outbox o JOIN boss_appointments.bookings b ON b.id = o.booking_id
      WHERE b.visitor_name = $1 AND o.recipient = $2
    `, [webBooking.name, head]);
    assert.equal(webNotice.recipient, head);
    await db.query("UPDATE boss_appointments.line_outbox SET next_attempt_at = '-infinity' WHERE id = $1", [webNotice.id]);
    await worker.workOnce();
    assert.equal(outgoing.at(-1).to, head);
    assert.match(JSON.stringify(outgoing.at(-1).messages[0].contents.body), /Web Visitor for staff/);
    assert.match(outgoing.at(-1).messages[0].contents.footer.contents[0].action.uri, new RegExp(`${webNotice.booking_id}$`));

    if (bookableToday.length) {
      const opened = await lineOwner("put", "/settings/today-hours")
        .set("Origin", origin).set("Cookie", cookie)
        .send({ date: todayBooking.date, ...overrideHours }).expect(200);
      assert.equal(opened.body.today_availability, "open");
      const { times } = (await lineApi.get(`${base}/slots`).query({ date: todayBooking.date }).expect(200)).body;
      await lineApi.post(`${base}/line/bookings`).set("X-Forwarded-For", "198.51.100.242, 172.64.0.1")
        .send({ ...payload, date: todayBooking.date, time: times.at(-1), requestId: randomUUID() }).expect(201);
    }
  });
});
