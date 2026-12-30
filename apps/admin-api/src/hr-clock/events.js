"use strict";

// The caller supplies a verified grant. Neither a device nor a browser can
// select a subject, source, database, or API URL in the request payload.
function exact(value, fields) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k));
}

function safeDate(day) {
  if (typeof day !== "string" || !/^20\d\d-\d\d-\d\d$/.test(day)) return false;
  const d = new Date(day + "T00:00:00Z");
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === day;
}

function stamp(t) {
  return typeof t === "string" && t.length === 19 && safeDate(t.slice(0, 10)) &&
    /^ (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(t.slice(10));
}

function interval(q) {
  if (!exact(q, ["from", "to"]) || !safeDate(q.from) || !safeDate(q.to)) return null;
  const days = (Date.parse(q.to) - Date.parse(q.from)) / 86400000;
  return days >= 0 && days <= 30 ? { from: q.from, to: q.to } : null;
}

function batch(body) {
  if (!exact(body, ["version", "events"]) || body.version !== 1 ||
      !Array.isArray(body.events) || body.events.length < 1 || body.events.length > 250) return null;
  const seen = new Set();
  const times = new Set();
  const rows = [];
  for (const e of body.events) {
    if (!exact(e, ["id", "punch_time", "state", "upload_time"]) ||
        !stamp(e.punch_time) || (e.upload_time !== "" && !stamp(e.upload_time)) ||
        typeof e.state !== "string" || !/^[A-Za-z][A-Za-z0-9 ._-]{0,47}$/.test(e.state) ||
        typeof e.id !== "string" || seen.has(e.id) || times.has(e.punch_time)) return null;
    // The sanitized CSV has no BioTime transaction ID. Its separate key space
    // prevents confusing derived labels with real device identifiers.
    if (!/^[1-9]\d{0,18}$/.test(e.id) && e.id !== "csv." + e.punch_time.replace(/\D/g, "")) return null;
    seen.add(e.id);
    times.add(e.punch_time);
    rows.push({ id: e.id, punch_time: e.punch_time, state: e.state, upload_time: e.upload_time });
  }
  return rows.sort((a, b) => a.punch_time.localeCompare(b.punch_time));
}

module.exports = { exact, interval, batch, safeDate, stamp };
