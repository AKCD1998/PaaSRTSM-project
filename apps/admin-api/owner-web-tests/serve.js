import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const prefix = "/boss-appointments/owner/";
const api = "/api/boss-appointments/owner";
const sessions = new Map();
const cookieName = "fixture_owner";
const cookieScope = `Path=${api}; HttpOnly; SameSite=Strict`;
const files = {
  "": ["index.html", "text/html"],
  "line/": ["index.html", "text/html"],
  "owner.js": ["owner.js", "text/javascript"],
  "owner.css": ["owner.css", "text/css"],
  "setup.html": ["setup.html", "text/html"],
  "setup.js": ["setup.js", "text/javascript"],
};

function json(res, status, value) {
  return res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(value));
}

async function body(req) {
  let text = "";
  for await (const chunk of req) text += chunk;
  return JSON.parse(text);
}

async function handleApi(req, res, pathname) {
  const route = `${req.method} ${pathname.slice(api.length)}`;
  const cookie = req.headers.cookie?.match(/(?:^|; )fixture_owner=([^;]+)/)?.[1];
  const lineKey = req.headers.authorization?.match(/^LineSession ([\w-]{43})$/)?.[1];
  if (route === "POST /auth/line") {
    const { accessToken } = await body(req);
    const canViewArchive = accessToken === "approved-archive-fixture";
    if (cookie || (!canViewArchive && accessToken !== "approved-fixture")) return json(res, 403, { error: "Forbidden" });
    const session = randomUUID().replaceAll("-", "") + "123456789ab";
    sessions.set(session, { accepting: true, canViewArchive });
    return json(res, 200, { session });
  }
  if (route === "POST /auth/login") {
    const { username, password } = await body(req);
    if (username !== "boss-fixture" || password !== "fixture-password") {
      return json(res, 401, { error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" });
    }
    const id = randomUUID();
    sessions.set(id, { accepting: true });
    return res.writeHead(204, { "Set-Cookie": `${cookieName}=${id}; ${cookieScope}; Max-Age=604800` }).end();
  }
  if (route === "POST /auth/logout") {
    if (lineKey) {
      sessions.delete(lineKey);
      return res.writeHead(204).end();
    }
    sessions.delete(cookie);
    return res.writeHead(204, { "Set-Cookie": `${cookieName}=; ${cookieScope}; Max-Age=0` }).end();
  }
  const session = sessions.get(lineKey || cookie);
  if (!session) return json(res, 401, { error: "Unauthorized" });
  if (route === "GET /test-archive" && session.canViewArchive) {
    return json(res, 200, { bookings: [{
      name: "Archived Fixture", company: "Fixture Company",
      date: "2026-12-06", start: "13:00", end: "13:30", purposes: ["invoice_submission"],
    }] });
  }
  if (route === "GET /calendar") {
    const query = new URL(req.url, "http://127.0.0.1").searchParams;
    const inRange = item => item.start.slice(0, 10) >= query.get("from") &&
      item.start.slice(0, 10) < query.get("until");
    return json(res, 200, {
      bookings: [{
        id: "fixture-booking", name: "Fixture Visitor", company: "Fixture Company", phone: "0800000000",
        email: "representative@example.test",
        start: "2026-12-07T09:00", end: "2026-12-07T09:30", source: "web",
        purposes: ["invoice_submission", "product_presentation"],
      }, {
        id: "fixture-tomorrow", name: "Tomorrow Visitor", company: "Fixture Company", phone: "0800000001",
        start: "2026-12-08T13:00", end: "2026-12-08T13:30", source: "web", purposes: ["invoice_submission"],
      }, {
        id: "fixture-later", name: "Later Visitor", company: "Fixture Company", phone: "0800000002",
        start: "2026-12-15T14:00", end: "2026-12-15T14:30", source: "web", purposes: ["product_presentation"],
      }].filter(inRange),
      blocks: [],
      google_events: [{
        title: "Fixture Google all-day event", start: "2026-12-07", end: "2026-12-08",
        all_day: true, source: "google",
      }].filter(item => item.start < query.get("until") && item.end > query.get("from")),
      google_sync: { read_status: "partial", pending: 1 },
      google_calendar_id: "appointment-fixture@group.calendar.google.com",
    });
  }
  if (route === "PATCH /settings") session.accepting = (await body(req)).accepting;
  if (route === "GET /settings" || route === "PATCH /settings") {
    return json(res, 200, {
      accepting: session.accepting,
      ...(session.canViewArchive && { can_view_test_archive: true }),
      today_availability: session.accepting ? "open" : "closed",
      first_date: "2026-12-07",
      last_date: "2027-01-06",
      weekly_hours: [{ weekday: 1, start: "09:00", end: "17:00" }],
    });
  }
  return json(res, 404, { error: "Unexpected test request" });
}

createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  if (pathname.startsWith(`${api}/`)) {
    try {
      return await handleApi(req, res, pathname);
    } catch {
      return json(res, 400, { error: "Invalid test request" });
    }
  }
  const asset = pathname.startsWith(prefix) && Object.hasOwn(files, pathname.slice(prefix.length)) ?
    files[pathname.slice(prefix.length)] : null;
  if (!asset) return res.writeHead(404).end();
  const [file, type] = asset;
  const content = await readFile(new URL(`../owner-web/${file}`, import.meta.url));
  return res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }).end(content);
}).listen(4174, "127.0.0.1");
