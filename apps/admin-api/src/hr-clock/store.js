"use strict";

const { Pool } = require("pg");
const payroll = require("./payroll");

// Fail closed even for an accidental copy of another application's URL.
// No pg connection-string options may override TLS, role, or database.
function connectionOptions(value) {
  if (typeof value !== "string" || value.length > 1024) return null;
  try {
    const url = new URL(value);
    if (!["postgresql:", "postgres:"].includes(url.protocol) ||
        url.username !== "sc_hr_clock_app" || url.pathname !== "/sc_hr_clock" ||
        !/^[A-Za-z0-9_-]{32,128}$/.test(url.password) || url.search || url.hash ||
        (url.port && url.port !== "5432") ||
        !/^dpg-[a-z0-9]+-[a-z]\.virginia-postgres\.render\.com$/.test(url.hostname)) return null;
    return {
      host: url.hostname, user: url.username, database: "sc_hr_clock", password: url.password, port: 5432,
      ssl: { rejectUnauthorized: true }, application_name: "sc-hr-clock",
      max: 2, connectionTimeoutMillis: 4000, idleTimeoutMillis: 20000,
      statement_timeout: 5000, lock_timeout: 2000, idle_in_transaction_session_timeout: 8000,
    };
  } catch { return null; }
}

const recordSet = "jsonb_to_recordset($3::jsonb) AS x(id text,punch_time text,state text,upload_time text)";

function storage(pool) {
  return {
    async grant(hash, action) {
      if (action === "sync") return payroll.syncGrant(pool,hash);
      const r = await pool.query(
        "SELECT source_key AS source, subject_key AS subject, " +
        "to_char(date_from,'YYYY-MM-DD') AS start, to_char(date_to,'YYYY-MM-DD') AS finish, " +
        "to_regclass('sc_hr.sync_links') IS NOT NULL AS extended " +
        "FROM sc_hr.grants WHERE digest=$1 AND action=$2 AND enabled AND expires_at>now() " +
        "AND current_database()='sc_hr_clock' AND current_user='sc_hr_clock_app'",
        [hash, action]);
      if (!r.rows.length) return null;
      const {extended,...who}=r.rows[0];
      if (extended && action==="view") who.viewer=hash;
      return who;
    },
    appendSync: (digest,packet) => payroll.appendSync(pool,digest,packet),
    calendar: (who,range) => payroll.calendar(pool,who,range),
    async list(who, range) {
      const r = await pool.query(
        "SELECT to_char(punch_at,'YYYY-MM-DD HH24:MI:SS') AS punch_time, punch_state AS state, " +
        "COALESCE(to_char(uploaded_at,'YYYY-MM-DD HH24:MI:SS'),'') AS upload_time " +
        "FROM sc_hr.punches WHERE source_key=$1 AND subject_key=$2 " +
        "AND punch_at >= GREATEST($3::date,$5::date) AND punch_at < LEAST($4::date,$6::date)+1 " +
        "ORDER BY punch_at LIMIT 10001",
        [who.source, who.subject, range.from, range.to, who.start, who.finish]);
      const rows = r.rows;
      if(who.viewer) rows.push(...await payroll.extraTimes(pool,who,range));
      if (rows.length > 10000) throw new Error("HR_RESULT_LIMIT");
      return rows.sort((a,b)=>a.punch_time.localeCompare(b.punch_time))
        .map(({ punch_time, state, upload_time }) => ({ punch_time, state, upload_time }));
    },
    async append(who, events) {
      const c = await pool.connect();
      let discard = false;
      try {
        await c.query("BEGIN");
        const params = [who.source, who.subject, JSON.stringify(events)];
        const insert = await c.query(
          "INSERT INTO sc_hr.punches(source_key,subject_key,punch_at,punch_state,uploaded_at) " +
          "SELECT $1,$2,x.punch_time::timestamp,x.state,NULLIF(x.upload_time,'')::timestamp " +
          "FROM " + recordSet + " ORDER BY x.punch_time ON CONFLICT DO NOTHING", params);
        await c.query(
          "INSERT INTO sc_hr.receipts(source_key,subject_key,event_id,punch_at,imported) " +
          "SELECT $1,$2,x.id,x.punch_time::timestamp,left(x.id,4)='csv.' FROM " +
          recordSet + " ORDER BY x.punch_time ON CONFLICT DO NOTHING", params);
        const check = await c.query(
          "SELECT COUNT(*)::int AS n FROM sc_hr.punches p JOIN sc_hr.receipts r " +
          "USING(source_key,subject_key,punch_at) JOIN " + recordSet + " ON r.event_id=x.id " +
          "WHERE p.source_key=$1 AND p.subject_key=$2 AND p.punch_at=x.punch_time::timestamp " +
          "AND p.punch_state=x.state AND p.uploaded_at IS NOT DISTINCT FROM NULLIF(x.upload_time,'')::timestamp",
          params);
        if (check.rows[0].n !== events.length) {
          await c.query("ROLLBACK");
          return null;
        }
        await c.query("COMMIT");
        return insert.rowCount;
      } catch (e) {
        try { await c.query("ROLLBACK"); } catch { discard = true; }
        throw e;
      } finally { c.release(discard); }
    },
    close: () => pool.end(),
  };
}

function openStore(value) {
  const options = connectionOptions(value);
  if (!options) return null;
  const pool = new Pool(options); // Lazy. No connections, migrations or jobs on startup.
  pool.on("error", () => console.warn("[sc-hr-clock] Idle connection closed"));
  return storage(pool);
}

module.exports = { connectionOptions, storage, openStore };
