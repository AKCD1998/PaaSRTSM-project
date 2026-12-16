"use strict";

const { createHash, createHmac, timingSafeEqual } = require("node:crypto");
const cookieParser = require("cookie-parser");
const express = require("express");
const { AppointmentError, UNAVAILABLE, UUID, createBossAppointmentsService } = require("../services/bossAppointments");
const { createBossAppointmentsOwnerAuth, SESSION_AGE_MS } = require("../services/bossAppointmentsOwnerAuth");
const { scpdaClientIp: getClientIp } = require("../services/scpdaClientIp");

const TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
const LINE_BEARER = /^[A-Za-z0-9._~+/-]+={0,2}$/;
const OWNER_ORIGIN = "https://paasrtsm-project.onrender.com";
const SESSION_COOKIE = "__Secure-sc_boss_owner";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "strict", path: "/api/boss-appointments/owner" };

function createBossAppointmentsRouter({ config, db, google, line }) {
  const token = config.bossAppointmentsOwnerToken;
  if (!db || !token || !TOKEN.test(token)) return null;

  const service = createBossAppointmentsService(db, google, line);
  const auth = createBossAppointmentsOwnerAuth(db);
  const { ownerIds = [], loginChannelId, archiveAdminId } = config.bossAppointmentsLine || {};
  // An allowlist or channel change also invalidates outstanding LINE sessions.
  const lineScope = line && ownerIds.length === 2 ? `line:${loginChannelId}:${ownerIds.join(",")}:` : null;
  const archiveScope = lineScope && ownerIds.includes(archiveAdminId)
    ? `${lineScope}archive:${archiveAdminId}:` : null;
  const ownerDigest = createHash("sha256").update(token).digest();
  const router = express.Router();
  const owner = express.Router();
  const parseJson = express.json({ limit: "32kb" });
  const run = (handler) => (req, res, next) => handler(req, res, next).catch(next);
  const notFound = (_req, res) => res.status(404).json({ error: "ไม่พบรายการ" });
  const requireJson = (req, res, next) => {
    if (!req.is("application/json")) return res.status(415).json({ error: "ต้องส่งข้อมูลแบบ JSON" });
    return parseJson(req, res, next);
  };

  router.use((_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  router.get("/", run(async (_req, res) => res.json(await service.settings())));
  router.get("/slots", run(async (req, res) => res.json(await service.slots(req.query.date))));
  const rateLimit = (scope, error) => run(async (req, res, next) => {
    // Reuse the shared service's Render/Cloudflare address resolution.
    const clientHash = createHmac("sha256", token).update(`${scope}:${getClientIp(req)}`).digest("hex");
    if (!await service.recordAttempt(clientHash)) {
      return res.set("Retry-After", "60").status(429).json({ error });
    }
    return next();
  });
  const bookingRateLimit = rateLimit("booking-ip", "ส่งแบบฟอร์มบ่อยเกินไป กรุณารอประมาณ 1 นาที");
  router.post("/bookings", bookingRateLimit, requireJson, run(async (req, res) => {
    return res.status(201).json(await service.reserve(req.body));
  }));
  if (line) {
    async function verifyLineUser(body) {
      const { idToken, accessToken } = body || {};
      const usesAccessToken = accessToken !== undefined;
      const credential = usesAccessToken ? accessToken : idToken;
      if (typeof credential !== "string" || credential.length < 20 || credential.length > 6000 ||
          (usesAccessToken && (idToken !== undefined || !LINE_BEARER.test(credential)))) {
        throw new AppointmentError(400, "กรุณาเปิดฟอร์มจาก LINE แล้วลองอีกครั้ง");
      }
      const userId = await (usesAccessToken ? line.verifyAccessToken(credential) : line.verifyIdToken(credential));
      if (!userId) throw new AppointmentError(401, "กรุณาเข้าสู่ระบบ LINE อีกครั้ง");
      return userId;
    }

    router.post("/line/bookings", bookingRateLimit, requireJson, run(async (req, res) => {
      const requestId = req.body?.requestId;
      if (typeof requestId !== "string" || !UUID.test(requestId)) {
        throw new AppointmentError(400, "กรุณาเปิดฟอร์มจาก LINE แล้วลองอีกครั้ง");
      }
      const userId = await verifyLineUser(req.body);
      return res.status(201).json(await service.reserve(req.body, { userId, requestId }));
    }));
    const myBookingsLimit = rateLimit("line-appointments-ip", "เปิดรายการนัดบ่อยเกินไป กรุณารอสักครู่");
    router.post("/line/my-appointments", myBookingsLimit, requireJson, run(async (req, res) => {
      const userId = await verifyLineUser(req.body);
      const appointments = await service.myLineBookings(userId);
      return res.json({ appointments, ...(google?.ready && { calendar_invites: true }) });
    }));
    const inviteLimit = rateLimit("line-calendar-invite-ip", "ส่งคำขอบ่อยเกินไป กรุณารอสักครู่");
    router.post("/line/my-appointments/:id/calendar-invite", inviteLimit, requireJson, run(async (req, res) => {
      const userId = await verifyLineUser(req.body);
      if (!UUID.test(req.params.id)) return notFound(req, res);
      await service.requestCalendarInvite(req.params.id, userId, req.body.email);
      return res.status(202).json({ email_requested: true });
    }));
  }

  const validBootstrapToken = (req) => {
    const header = req.get("Authorization") || "";
    const match = /^Bearer ([A-Za-z0-9_-]{43,128})$/i.exec(header);
    return Boolean(match && timingSafeEqual(ownerDigest, createHash("sha256").update(match[1]).digest()));
  };
  const requireOwnerOrigin = (req, res, next) => {
    if (req.get("Origin") !== OWNER_ORIGIN) return res.status(403).json({ error: "Forbidden" });
    return next();
  };
  const unauthorized = (_req, res) => res.status(401).json({ error: "Unauthorized" });

  owner.use(cookieParser());
  owner.post("/auth/line", requireOwnerOrigin, requireJson,
    rateLimit("owner-line-login-ip", "ลองเข้าสู่ระบบบ่อยเกินไป กรุณารอ 1 นาที"),
    run(async (req, res) => {
      if (!lineScope) return notFound(req, res);
      const { accessToken } = req.body || {};
      if (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 6000 ||
          !LINE_BEARER.test(accessToken) || Object.keys(req.body).length !== 1) return unauthorized(req, res);
      const userId = await line.verifyAccessToken(accessToken);
      if (!userId) return unauthorized(req, res);
      if (!ownerIds.includes(userId)) return res.status(403).json({ error: "บัญชี LINE นี้ไม่มีสิทธิ์จัดการนัด" });
      const scope = archiveScope && userId === archiveAdminId ? archiveScope : lineScope;
      const session = await auth.createSession(scope, 60 * 60_000);
      return res.json({ session });
    }));
  // LINE sessions are held by the open page only. Never fall back to a web cookie.
  owner.use(run(async (req, res, next) => {
    const authorization = req.get("Authorization") || "";
    if (!/^LineSession\b/i.test(authorization)) return next();
    const session = /^LineSession ([\w-]{43})$/i.exec(authorization)?.[1];
    if (!lineScope || !session) return unauthorized(req, res);
    const canViewArchive = Boolean(archiveScope && await auth.hasSession(session, archiveScope));
    if (!canViewArchive && !await auth.hasSession(session, lineScope)) return unauthorized(req, res);
    req.lineOwnerSession = session;
    req.lineOwnerScope = canViewArchive ? archiveScope : lineScope;
    req.canViewTestArchive = canViewArchive;
    return next();
  }));
  owner.post("/auth/setup", requireOwnerOrigin, (req, res, next) =>
    validBootstrapToken(req) ? next() : unauthorized(req, res), requireJson, run(async (req, res) => {
    if (await auth.hasOwner()) throw new AppointmentError(409, "ตั้งบัญชีหัวหน้าแล้ว");
    await auth.createOwner(req.body);
    return res.sendStatus(201);
  }));
  owner.post("/auth/login", requireOwnerOrigin, requireJson, run(async (req, res) => {
    const clientHash = createHmac("sha256", token).update(`owner-login-ip:${getClientIp(req)}`).digest("hex");
    if (!await service.recordAttempt(clientHash)) {
      return res.set("Retry-After", "60").status(429).json({ error: "ลองเข้าสู่ระบบบ่อยเกินไป กรุณารอ 1 นาที" });
    }
    const session = await auth.login(req.body);
    if (!session) return res.status(401).json({ error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" });
    const cookie = req.body?.remember === false ? cookieOptions : { ...cookieOptions, maxAge: SESSION_AGE_MS };
    return res.cookie(SESSION_COOKIE, session, cookie).sendStatus(204);
  }));
  owner.post("/auth/logout", requireOwnerOrigin, run(async (req, res) => {
    if (req.lineOwnerSession) {
      await auth.logout(req.lineOwnerSession, req.lineOwnerScope);
      return res.sendStatus(204);
    }
    await auth.logout(req.cookies[SESSION_COOKIE]);
    return res.clearCookie(SESSION_COOKIE, cookieOptions).sendStatus(204);
  }));
  owner.use(run(async (req, res, next) => {
    if (req.lineOwnerSession || await auth.hasSession(req.cookies[SESSION_COOKIE])) {
      return req.method === "GET" || req.method === "HEAD" ? next() : requireOwnerOrigin(req, res, next);
    }
    // Preserve the existing owner until the new account has been set up.
    if (validBootstrapToken(req) && !await auth.hasOwner()) return next();
    return unauthorized(req, res);
  }));
  owner.param("id", (req, res, next, id) => UUID.test(id) ? next() : notFound(req, res));
  owner.get("/settings", run(async (req, res) => res.json({
    ...await service.settings(true),
    ...(req.canViewTestArchive && { can_view_test_archive: true }),
  })));
  owner.get("/test-archive", run(async (req, res) => {
    if (!req.canViewTestArchive) return notFound(req, res);
    return res.json({ bookings: await service.testBookingArchive() });
  }));
  owner.patch("/settings", requireJson, run(async (req, res) => res.json(await service.updateSettings(req.body))));
  owner.put("/settings/today-hours", requireJson, run(async (req, res) => res.json(await service.openToday(req.body))));
  owner.get("/calendar", run(async (req, res) => res.json(await service.calendar(req.query.from, req.query.until))));
  owner.get("/bookings/:id", run(async (req, res) => res.json(await service.booking(req.params.id))));
  owner.get("/bookings/:id/slots", run(async (req, res) => res.json(await service.rescheduleSlots(req.params.id, req.query.date))));
  owner.post("/bookings/:id/reschedule", requireJson, run(async (req, res) =>
    res.json(await service.reschedule(req.params.id, req.body))));
  owner.post("/bookings/:id/cancel", run(async (req, res) => {
    if (!await service.cancel(req.params.id)) return notFound(req, res);
    return res.sendStatus(204);
  }));
  owner.post("/blocks", requireJson, run(async (req, res) => res.status(201).json(await service.addBlock(req.body))));
  owner.put("/blocks/:id", requireJson, run(async (req, res) => {
    const block = await service.updateBlock(req.params.id, req.body);
    return block ? res.json(block) : notFound(req, res);
  }));
  owner.delete("/blocks/:id", run(async (req, res) => {
    if (!await service.removeBlock(req.params.id)) return notFound(req, res);
    return res.sendStatus(204);
  }));
  router.use("/owner", owner);

  router.use(notFound);
  router.use((error, req, res, _next) => {
    if (error instanceof AppointmentError) return res.status(error.status).json({ error: error.message });
    if (error.constraint === "boss_active_booking_start") return res.status(409).json({ error: UNAVAILABLE });
    if (error.type === "entity.too.large") return res.status(413).json({ error: "ข้อมูลมีขนาดใหญ่เกินไป" });
    if (error.status >= 400 && error.status < 500) {
      return res.status(error.status).json({ error: "รูปแบบข้อมูลไม่ถูกต้อง" });
    }
    const code = /^[A-Z0-9]{5}$/.test(error.code) ? error.code : "unknown";
    console.error(`[boss-appointments:${req.requestId}] ${code}`);
    return res.status(503).json({ error: "ระบบนัดหมายยังไม่พร้อม กรุณาลองใหม่ภายหลัง" });
  });
  return router;
}

module.exports = { createBossAppointmentsRouter };
