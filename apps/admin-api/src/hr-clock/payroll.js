"use strict";

const {exact,safeDate,stamp} = require("./events");
const compare = (a,b) => a.punch_time.localeCompare(b.punch_time);
const monthIndex = s => Number(s.slice(0,4))*12+Number(s.slice(5,7))-1;
function days(list,last) {
  return Array.isArray(list) && list.length<=last && list.every((d,i)=>
    Number.isInteger(d) && d>=1 && d<=last && (!i || d>list[i-1]));
}
function parseSync(body,who) {
  if (!body || body.version!==2) return null;
  if (body.kind==="schedule") {
    if (!exact(body,["version","kind","months"]) || !Array.isArray(body.months) ||
        !body.months.length || body.months.length>16) return null;
    const seen=new Set();
    for (const x of body.months) {
      if (!exact(x,["month","corrected","off","blank"]) || typeof x.month!=="string" ||
          !safeDate(x.month+"-01") || typeof x.corrected!=="boolean" ||
          seen.has(x.month) || x.month<who.start.slice(0,7) ||
          monthIndex(x.month)>monthIndex(who.finish)+2) return null;
      const last=new Date(Date.UTC(+x.month.slice(0,4),+x.month.slice(5),0)).getUTCDate();
      if (!days(x.off,last) || !days(x.blank,last) || x.blank.length===last ||
          x.off.some(d=>x.blank.includes(d))) return null;
      seen.add(x.month);
    }
    return body;
  }
  const fields=["version","kind","events","through"];
  if(body.partial===true) fields.push("partial");
  if(body.kind!=="punches" || !exact(body,fields) ||
      !Array.isArray(body.events) || !body.events.length || body.events.length>200 ||
      !safeDate(body.through) || body.through>who.finish || body.through<who.start) return null;
  const seen=new Set(), times=new Set();
  for(const e of body.events) {
    if(!exact(e,["ref","punch_time","state","upload_time"]) ||
       typeof e.ref!=="string" || !/^[a-f0-9]{64}$/.test(e.ref) || seen.has(e.ref) ||
       !stamp(e.punch_time) || times.has(e.punch_time) || e.punch_time.slice(0,10)<who.start ||
       e.punch_time.slice(0,10)>body.through || (e.upload_time!=="" && !stamp(e.upload_time)) ||
       typeof e.state!=="string" || !/^[A-Za-z][A-Za-z0-9 ._-]{0,47}$/.test(e.state)) return null;
    seen.add(e.ref);
    times.add(e.punch_time);
  }
  return {...body,events:[...body.events].sort(compare)};
}
async function syncGrant(db,digest) {
  const q=await db.query(
    "SELECT l.source_key AS source,l.subject_key AS subject, to_char(g.date_from,'YYYY-MM-DD') AS start,"+
    " to_char(now() AT TIME ZONE 'Asia/Bangkok','YYYY-MM-DD') AS finish FROM sc_hr.sync_links l"+
    " JOIN sc_hr.grants g ON l.view_digest=g.digest AND l.source_key=g.source_key AND l.subject_key=g.subject_key"+
    " WHERE l.sync_digest=$1 AND l.enabled AND g.action='view' AND g.enabled AND g.expires_at>now()"+
    " AND current_user='sc_hr_clock_app' AND current_database()='sc_hr_clock'",[digest]);
  return q.rows[0] || null;
}
const records="jsonb_to_recordset($3::jsonb) AS x(ref text,punch_time text,state text,upload_time text)";
async function addTimes(c,who,payload) {
  const args=[who.source,who.subject,JSON.stringify(payload.events)];
  // An existing timestamp must match exactly, even for a replay of the old CSV.
  // The original tables remain SELECT-only for this service.
  const ins=await c.query(
    "INSERT INTO sc_hr.additional_punches(source_key,subject_key,event_ref,punch_at,punch_state,uploaded_at)"+
    " SELECT $1,$2,x.ref,x.punch_time::timestamp,x.state,NULLIF(x.upload_time,'')::timestamp FROM "+records+
    " WHERE NOT EXISTS(SELECT FROM sc_hr.punches p WHERE p.source_key=$1 AND p.subject_key=$2 AND p.punch_at=x.punch_time::timestamp)"+
    " ORDER BY x.punch_time ON CONFLICT DO NOTHING",args);
  const matches=await c.query(
    "WITH times AS (SELECT punch_at,punch_state,uploaded_at,NULL::text AS event_ref FROM sc_hr.punches WHERE source_key=$1 AND subject_key=$2"+
    " UNION ALL SELECT punch_at,punch_state,uploaded_at,event_ref FROM sc_hr.additional_punches WHERE source_key=$1 AND subject_key=$2)"+
    " SELECT count(*)::int AS n FROM times t JOIN "+records+" ON t.punch_at=x.punch_time::timestamp"+
    " WHERE (t.event_ref IS NULL OR t.event_ref=x.ref) AND t.punch_state=x.state"+
    " AND t.uploaded_at IS NOT DISTINCT FROM NULLIF(x.upload_time,'')::timestamp",args);
  if(matches.rows[0].n!==payload.events.length)return null;
  // A batch may end in the middle of a day. Only the final acknowledged
  // batch can advance the successful source check shown on a pay slip.
  if(payload.partial) return {received:payload.events.length,inserted:ins.rowCount};
  await c.query(
    "INSERT INTO sc_hr.clock_checks(source_key,subject_key,through_day) SELECT $1,$2,$3::date"+
    " WHERE NOT EXISTS(SELECT 1 FROM sc_hr.clock_checks WHERE source_key=$1 AND subject_key=$2"+
    " AND checked_at>now()-interval '10 minutes' AND through_day>=$3::date)",[who.source,who.subject,payload.through]);
  return {received:payload.events.length,inserted:ins.rowCount};
}
async function addRoster(c,who,months) {
  let inserted=0;
  for(const m of months) {
    const keys=[who.source,who.subject,m.month+"-01"];
    const prev=await c.query(
      "SELECT revised,off_days,blank_days,checked_at>now()-interval '6 hours' AS recent FROM sc_hr.roster_revisions"+
      " WHERE source_key=$1 AND subject_key=$2 AND month_start=$3::date ORDER BY checked_at DESC LIMIT 1",keys);
    const old=prev.rows[0];
    if(old?.revised && !m.corrected) return null;
    if(old?.recent && old.revised===m.corrected && old.off_days.join()===m.off.join() && old.blank_days.join()===m.blank.join())continue;
    await c.query("INSERT INTO sc_hr.roster_revisions(source_key,subject_key,month_start,revised,off_days,blank_days)"+
      " VALUES($1,$2,$3::date,$4,$5,$6)",[...keys,m.corrected,m.off,m.blank]);
    inserted++;
  }
  return {received:months.length,inserted};
}
async function appendSync(pool,digest,payload) {
  const c=await pool.connect();
  let discard=false;
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(157741,2)");
    const who=await syncGrant(c,digest);
    const body=who && parseSync(payload,who);
    if(!body) {await c.query("ROLLBACK");return null;}
    const outcome=body.kind==="punches" ? await addTimes(c,who,body) : await addRoster(c,who,body.months);
    await c.query(outcome ? "COMMIT" : "ROLLBACK");
    return outcome;
  } catch(err) {
    try {await c.query("ROLLBACK");} catch {discard=true;}
    throw err;
  } finally { c.release(discard); }
}
async function extraTimes(pool,who,range) {
  const q=await pool.query(
    "SELECT to_char(p.punch_at,'YYYY-MM-DD HH24:MI:SS') AS punch_time,p.punch_state AS state,"+
    " COALESCE(to_char(p.uploaded_at,'YYYY-MM-DD HH24:MI:SS'),'') AS upload_time FROM sc_hr.additional_punches p"+
    " JOIN sc_hr.sync_links l USING(source_key,subject_key) WHERE l.view_digest=$1 AND p.source_key=$2 AND p.subject_key=$3"+
    " AND p.punch_at>=GREATEST($4::date,$6::date) AND p.punch_at<$5::date+1 ORDER BY p.punch_at LIMIT 10001",
    [who.viewer,who.source,who.subject,range.from,range.to,who.start]);
  return q.rows;
}
async function calendar(pool,who,range) {
  const empty={months:[],checked:null,since:who.start,through:who.finish};
  if(!who.viewer)return empty;
  const args=[who.viewer,who.source,who.subject];
  const q=await pool.query(
    "SELECT DISTINCT ON (r.month_start) to_char(r.month_start,'YYYY-MM') AS month,r.revised AS corrected,"+
    " r.off_days AS off,r.blank_days AS blank,r.checked_at AS checked FROM sc_hr.roster_revisions r"+
    " JOIN sc_hr.sync_links l USING(source_key,subject_key) WHERE l.view_digest=$1 AND r.source_key=$2 AND r.subject_key=$3"+
    " AND r.month_start BETWEEN date_trunc('month',$4::date)::date AND date_trunc('month',$5::date)::date"+
    " ORDER BY r.month_start,r.checked_at DESC",[...args,range.from,range.to]);
  const last=await pool.query(
    "SELECT r.checked_at AS checked,to_char(r.through_day,'YYYY-MM-DD') AS through FROM sc_hr.clock_checks r JOIN sc_hr.sync_links l"+
    " USING(source_key,subject_key) WHERE l.view_digest=$1 AND r.source_key=$2 AND r.subject_key=$3"+
    " ORDER BY r.through_day DESC,r.checked_at DESC LIMIT 1",args);
  return {...empty,...last.rows[0],months:q.rows};
}

module.exports={parseSync,syncGrant,appendSync,extraTimes,calendar};
