"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const express = require("express");
const cookieParser = require("cookie-parser");
const { exact, batch, interval } = require("./events");
const { openStore } = require("./store");
const { parseSync } = require("./payroll");

const endpoint = "/api/hr-clock/v1";
const webDir = path.resolve(__dirname, "../../../sc-hr-web");
const cookie = "__Secure-sc_hr_clock";
const cookieOpts = { httpOnly: true, sameSite: "strict", secure: true, path: endpoint };
const ticketMs = 120000;
const sessionMs = 15 * 60000;
const digest = s => createHash("sha256").update(s).digest("hex");
const fail = (res, status, error) => res.status(status).json({ error });
const forbidden = res => fail(res, 403, "FORBIDDEN");
const unavailable = res => fail(res, 503, "HR_UNAVAILABLE");

function headers(res, network) {
  res.set({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; " +
      "img-src 'self' data:; connect-src " + (network ? "'self'" : "'none'") +
      "; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'",
  });
}

function webRouter(enabled) {
  const web = express.Router();
  web.use((req,res,next) => {
    headers(res, enabled && /^\/account\/?$/.test(req.path));
    next();
  });
  const page = (req,res) => {
    // Never depend on the availability of a static file for admin-api startup.
    fs.readFile(path.join(webDir,"index.html"), "utf8", (err,html) => {
      if (err) return unavailable(res);
      res.type("html").send(html.replace("__ACCOUNT_VISIBILITY__", enabled ? "" : "hidden"));
    });
  };
  web.get("/",page);
  if (enabled) web.get("/account",page);
  for (const file of ["clock.css", "attendance.js", "clock.js"]) {
    web.get("/" + file, (_req,res) => {
      res.sendFile(file, { root: webDir, cacheControl: false, lastModified: false }, err => {
        if (err && !res.headersSent) unavailable(res);
      });
    });
  }
  web.use((_req,res) => fail(res,404,"NOT_FOUND"));
  return web;
}

// Single-instance pilot. A restart or deploy forgets tickets and sessions,
// while the registered device stays enrolled. Store digests, never raw secrets.
function expiringMap(max, now) {
  const map = new Map();
  return {
    put(key, value, ttl) {
      const time = now();
      for (const [k, entry] of map) if (entry.until <= time) map.delete(k);
      if (map.size >= max && !map.has(key)) return false;
      map.set(key,{ value, until:time+ttl });
      return true;
    },
    get(key, consume = false) {
      const entry = map.get(key);
      if (!entry) return null;
      if (consume || entry.until <= now()) map.delete(key);
      return entry.until > now() ? entry.value : null;
    },
  };
}
function apiRouter(store, now) {
  const api = express.Router();
  const tickets = expiringMap(128,now);
  const sessions = expiringMap(256,now);
  const rates = expiringMap(2048,now);
  const json = express.json({limit:"64kb", strict:true, inflate:false});
  const run = fn => (req,res) => { Promise.resolve().then(() => fn(req,res)).catch(() => unavailable(res)); };
  const sessionHash = req => {
    const token = req.cookies?.[cookie];
    return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token) : "";
  };
  // Inventory and HR share an origin. A cookie alone must not let another
  // application on the same host read HR records. Require a tab-held proof.
  function session(req, consume = false) {
    const key = sessionHash(req);
    const entry = sessions.get(key);
    const proof = req.get("X-SC-HR-Proof") || "";
    if (!entry || !/^[A-Za-z0-9_-]{43}$/.test(proof) ||
        !timingSafeEqual(Buffer.from(entry.proof), Buffer.from(digest(proof)))) return null;
    if (consume) sessions.get(key, true);
    return entry.hash;
  }

  api.use((req,res,next) => {
    headers(res,false);
    if (req.method === "OPTIONS") return forbidden(res);
    const origin = req.get("Origin");
    if ((origin && origin !== "https://" + req.get("Host")) ||
        (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin")) return forbidden(res);
    if (req.method === "POST" && (Object.keys(req.query).length || !req.is("application/json"))) {
      return fail(res,400,"INVALID_DATA");
    }
    next();
  });
  api.get("/health", (_req,res) => res.json({ ok:true, access: store ? "device" : "local" }));
  api.use((req,res,next) => {
    if (!store) return unavailable(res);
    const key = digest(String(req.ip || req.socket.remoteAddress));
    let rate = rates.get(key);
    if (!rate) {
      rate = { attempts:0, requests:0 };
      if (!rates.put(key,rate,60000)) return fail(res,429,"TRY_LATER");
    }
    if (++rate.requests > 100 || (req.path.toLowerCase().startsWith("/session") && ++rate.attempts > 10))
      return fail(res,429,"TRY_LATER");
    next();
  });

  function device(action) {
    return (req,res,next) => {
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get("Authorization") || "");
      if (!token || req.get("Origin") || req.get("Sec-Fetch-Site")) return forbidden(res);
      const hash = digest(token[1]);
      Promise.resolve().then(() => store.grant(hash,action)).then(grant => {
        if (!grant) return forbidden(res);
        res.locals.hr = {grant, hash};
        next();
      }).catch(() => unavailable(res));
    };
  }
  api.post("/ingest", device("ingest"), json, run(async (req,res) => {
    const rows = batch(req.body);
    if (!rows) return fail(res,400,"INVALID_DATA");
    const {grant} = res.locals.hr;
    if (rows.some(e => e.punch_time.slice(0,10) < grant.start || e.punch_time.slice(0,10) > grant.finish))
      return forbidden(res);
    const inserted = await store.append(grant,rows);
    if (inserted === null) return fail(res,409,"SOURCE_CONFLICT");
    res.json({received:rows.length, inserted, replayed:rows.length-inserted});
  }));
  api.post("/device/sync", device("sync"), json, run(async (req,res) => {
    const {grant,hash}=res.locals.hr;
    const body=parseSync(req.body,grant);
    if (!body) return fail(res,400,"INVALID_DATA");
    const ack=await store.appendSync(hash,body);
    if (!ack) return fail(res,409,"SOURCE_CONFLICT");
    res.json({received:ack.received,inserted:ack.inserted,replayed:ack.received-ack.inserted});
  }));
  api.post("/device/ticket", device("view"), json, run(async (req,res) => {
    if (!exact(req.body,[])) return fail(res,400,"INVALID_DATA");
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const code = Array.from(randomBytes(16), b => alphabet[b & 31]).join("");
    if (!tickets.put(digest(code),res.locals.hr.hash,ticketMs)) return fail(res,429,"TRY_LATER");
    res.json({code, expires_in:ticketMs/1000});
  }));

  api.use(cookieParser());
  api.use((req,res,next) => {
    if (req.get("Authorization") || req.get("X-SC-HR") !== "clock" ||
        (req.method === "POST" && !req.get("Origin"))) return forbidden(res);
    next();
  });
  api.post("/session", json, run(async (req,res) => {
    if (!exact(req.body,["code"]) || typeof req.body.code !== "string" ||
        !/^[A-HJ-NP-Z2-9]{16}$/.test(req.body.code)) return forbidden(res);
    const hash = tickets.get(digest(req.body.code),true);
    if (!hash || !await store.grant(hash,"view")) return forbidden(res);
    const token = randomBytes(32).toString("base64url");
    const proof = randomBytes(32).toString("base64url");
    sessions.get(sessionHash(req),true);
    if (!sessions.put(digest(token),{ hash, proof:digest(proof) },sessionMs)) return fail(res,429,"TRY_LATER");
    res.cookie(cookie,token,{...cookieOpts,maxAge:sessionMs});
    res.json({expires_in:sessionMs/1000,proof});
  }));
  api.get(["/me","/payroll"], run(async (req,res) => {
    const hash = session(req);
    if (!hash) return forbidden(res);
    const who = await store.grant(hash,"view");
    if (!who) return forbidden(res);
    const range = interval(req.query);
    if (!range) return fail(res,400,"INVALID_RANGE");
    const times = await store.list(who,range);
    const reply={times:times.map(({punch_time,state,upload_time}) => ({punch_time,state,upload_time}))};
    if (req.path==="/payroll") {
      const {months,checked,since,through}=await store.calendar(who,range);
      reply.calendar={checked,since,through,months:months.map(({month,corrected,off,blank,checked}) =>
        ({month,corrected,off,blank,checked}))};
    }
    res.json(reply);
  }));
  api.post("/logout", json, (req,res) => {
    if (!session(req,true)) return forbidden(res);
    res.clearCookie(cookie,cookieOpts).status(204).end();
  });
  api.use((_req,res) => fail(res,404,"NOT_FOUND"));
  // Never pass a parser error (which can include the request) to a shared logger.
  api.use((err,_req,res,_next) => {
    if (err.status === 413) return fail(res,413,"TOO_LARGE");
    if (err.status >= 400 && err.status < 500) return fail(res,400,"INVALID_DATA");
    unavailable(res);
  });
  return api;
}

function mount(app, {databaseUrl, now = Date.now, store = openStore(databaseUrl)} = {}) {
  app.use("/hr",webRouter(!!store));
  app.use(endpoint,apiRouter(store,now));
  return { close:async () => store?.close?.() };
}

module.exports = {mount};
