"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createHash, randomBytes} = require("node:crypto");
const express = require("express");
const request = require("supertest");
const {mount} = require("../apps/admin-api/src/hr-clock");
const {connectionOptions} = require("../apps/admin-api/src/hr-clock/store");
const {interval,batch} = require("../apps/admin-api/src/hr-clock/events");
const clock = require("../apps/sc-hr-web/attendance");
const root = "/api/hr-clock/v1";
const origin = "https://clock.example.test";
const same = {Host:"clock.example.test", Origin:origin, "X-SC-HR":"clock"};
const hash = s => createHash("sha256").update(s).digest("hex");
const key = () => randomBytes(32).toString("base64url");
const event = {id:"9001",punch_time:"2024-02-11 08:00:00",state:"Check In",upload_time:"2024-02-11 08:00:01"};
const payload = (e=event) => ({version:1,events:[e]});
const fromTo = "?from=2024-02-11&to=2024-02-25";

function fixture(enabled = true) {
  const app = express();
  let time = 0;
  const view = key(), ingest = key(), alien = key();
  const map = new Map([[hash(view),"view"],[hash(ingest),"ingest"],[hash(alien),"view"]]);
  const captured = [];
  const store = {
    async grant(digest, action) {
      if (map.get(digest) !== action) return null;
      return {subject:digest === hash(alien) ? "two" : "one", source:"unit", start:"2024-02-01",finish:"2024-02-29"};
    },
    async list(who,range) {
      captured.push({who,range});
      return who.subject === "one" ? [{...event,secret:"filtered"}] : [];
    },
    async append(who,rows) {
      captured.push({who,rows});
      return rows.length;
    },
  };
  const mounted = mount(app,{store:enabled ? store : null,now:()=>time});
  app.use((_req,res) => res.set("Access-Control-Allow-Origin","*").sendStatus(418));
  const http = request(app);
  const device = (route,token,body={}) => http.post(root+route).set("Authorization","Bearer "+token).send(body);
  const issue = async (token=view) => (await device("/device/ticket",token).expect(200)).body.code;
  const exchange = code => http.post(root+"/session").set(same).send({code});
  const proofs = new Map();
  const login = async token => {
    const r = await exchange(await issue(token)).expect(200);
    const cookie = r.headers["set-cookie"][0].split(";")[0];
    proofs.set(cookie,r.body.proof);
    return cookie;
  };
  const me = (cookie,query=fromTo) => http.get(root+"/me"+query).set(same).set("Cookie",cookie)
    .set("X-SC-HR-Proof",proofs.get(cookie) || "");
  return {http,map,store,captured,view,ingest,alien,mounted,device,issue,exchange,me,login,proofs,advance:ms=>{time+=ms;}};
}

test("The local tool works without any database and does not inherit admin CORS",async()=>{
  const {http,mounted} = fixture(false);
  const home = await http.get("/hr/").expect(200).expect("Content-Type",/html/);
  assert.match(home.text,/id="accountLink" hidden/);
  const ids = [...home.text.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size, "interactive controls must not collide with SVG IDs");
  assert.match(home.text,/<button [^>]*id="print"/);
  assert.doesNotMatch(home.text,/__ACCOUNT|<script[^>]*>[^<]+/);
  assert.equal((home.text.match(/<script defer src="\/hr\/[^"]+"><\/script>/g) || []).length,2);
  assert.match(home.headers["content-security-policy"],/connect-src 'none'/);
  assert.match(home.headers["cache-control"],/no-store/);
  for(const path of ["/hr/clock.css","/hr/clock.js","/hr/attendance.js"]) await http.get(path).expect(200);
  for(const path of ["/hr/account/","/hr/.env","/hr/setup.sql","/hr/index.html","/hr/unknown"])
    await http.get(path).expect(404);
  await http.get(root+"/health").expect(200,{ok:true,access:"local"});
  await http.get(root+"/me"+fromTo).set("Cookie","admin_session=fake").expect(503);
  await http.post(root+"/ingest").send(payload()).expect(503);
  await http.post(root+"/session").send({code:"A".repeat(16)}).expect(503);
  await http.get("/admin/health").expect(418);
  await mounted.close();
});

test("HR is independent of the shared app, including its permissive CORS mode",async()=>{
  const {createApp} = require("../apps/admin-api/src/server");
  const {loadConfig} = require("../apps/admin-api/src/config");
  const config = loadConfig({});
  const db = {query:async()=>{throw Error("HR touched inventory");}};
  const {app,clock:running} = createApp({config:{...config,corsAllowAllOrigins:true},db});
  await request(app).get("/admin/health").expect(200);
  await request(app).get("/hr/").expect(200);
  const r = await request(app).options(root+"/me").set("Origin","https://untrusted.example").expect(403);
  assert.equal(r.headers["access-control-allow-origin"],undefined);
  await request(app).get(root+"/health").expect(200);
  await running.close();
});

test("Configuration accepts only the dedicated login and database, with authenticated TLS",()=>{
  const sample = "postgresql://sc_hr_clock_app:"+key()+"@dpg-example-a.virginia-postgres.render.com:5432/sc_hr_clock";
  const parsed = connectionOptions(sample);
  assert.equal(parsed.database,"sc_hr_clock");
  assert.equal(parsed.max,2);
  assert.equal(parsed.ssl.rejectUnauthorized,true);
  for (const value of [null,undefined,"","bad",sample+"?sslmode=disable",sample.replace("_app","_admin"),
    sample.replace(/clock$/,"other"),sample.replace("5432","1234"),sample.replace("render.com","render.com.invalid")])
    assert.equal(connectionOptions(value),null);
});

test("Machine and viewer roles cannot be swapped or chosen through an inventory credential",async()=>{
  const f = fixture();
  await f.device("/device/ticket",f.ingest).expect(403);
  await f.device("/ingest",f.view,payload()).expect(403);
  await f.device("/ingest",key(),payload()).expect(403);
  await f.http.get(root+"/me"+fromTo).set("Authorization","Bearer "+f.view).expect(403);
  await f.me("admin_session=unrelated").expect(403);
  await f.http.post(root+"/ingest").set(same).set("Authorization","Bearer "+f.ingest).send(payload()).expect(403);
  assert.equal(f.captured.length,0);
});

test("One-time codes are short-lived and can be redeemed once even in parallel",async()=>{
  const f = fixture();
  const code = await f.issue();
  assert.match(code,/^[A-HJ-NP-Z2-9]{16}$/);
  const choices = await Promise.all([f.exchange(code), f.exchange(code)]);
  assert.deepEqual(choices.map(r=>r.status).sort(),[200,403]);
  const r = choices.find(v=>v.status === 200);
  const header = r.headers["set-cookie"][0];
  for (const part of ["HttpOnly","Secure","SameSite=Strict","Path="+root,"Max-Age=900"]) assert.ok(header.includes(part));
  assert.ok(!header.includes(code) && !r.text.includes(f.view));
  const stale = await f.issue();
  f.advance(120001);
  await f.exchange(stale).expect(403);
});

test("A personal viewing session returns only time fields, honours revocation and expiry",async()=>{
  const f = fixture();
  const one = await f.login(), two = await f.login(f.alien);
  await f.http.get(root+"/me"+fromTo).set(same).set("Cookie",one).expect(403);
  await f.http.get(root+"/me"+fromTo).set(same).set("Cookie",one)
    .set("X-SC-HR-Proof",f.proofs.get(two)).expect(403);
  const r = await f.me(one).expect(200);
  assert.deepEqual(Object.keys(r.body.times[0]).sort(),["punch_time","state","upload_time"]);
  assert.equal(f.captured[0].who.subject,"one");
  assert.equal(r.headers["cache-control"],"private, no-store");
  await f.me(two).expect(200,{times:[]});
  await f.me(one,fromTo+"&subject=two").expect(400);
  await f.me(one,fromTo+"&to=2024-02-22").expect(400);
  f.map.delete(hash(f.view));
  await f.me(one).expect(403);
  f.advance(900001);
  await f.me(two).expect(403);
});

test("Logout invalidates the cookie and rejects cross-origin session use",async()=>{
  const f = fixture();
  const cookie = await f.login();
  await f.http.post(root+"/logout").set("Cookie",cookie).send({}).expect(403);
  await f.http.get(root+"/me"+fromTo).set(same).set("Origin","https://untrusted.example").set("Cookie",cookie).expect(403);
  await f.http.get(root+"/me"+fromTo).set(same).set("Sec-Fetch-Site","cross-site").set("Cookie",cookie).expect(403);
  await f.http.post(root+"/logout").set(same).set("Cookie",cookie).send({}).expect(403);
  const r = await f.http.post(root+"/logout").set(same).set("Cookie",cookie)
    .set("X-SC-HR-Proof",f.proofs.get(cookie)).send({}).expect(204);
  assert.match(r.headers["set-cookie"][0],/Expires=Thu, 01 Jan 1970/);
  await f.me(cookie).expect(403);
});

test("Ingest is scoped by grant, rejects unknown fields and never overwrites conflicts",async()=>{
  const f = fixture();
  await f.device("/ingest",f.ingest,payload()).expect(200,{received:1,inserted:1,replayed:0});
  assert.equal(f.captured[0].who.subject,"one");
  await f.device("/ingest",f.ingest,payload({...event,punch_time:"2025-01-01 09:00:00"})).expect(403);
  await f.device("/ingest",f.ingest,{...payload(),subject:"two"}).expect(400);
  await f.device("/ingest",f.ingest,payload({...event,photo:"omit"})).expect(400);
  await f.device("/ingest?employee=two",f.ingest,payload()).expect(400);
  f.store.append = async()=>0;
  await f.device("/ingest",f.ingest,payload()).expect(200,{received:1,inserted:0,replayed:1});
  f.store.append = async()=>null;
  await f.device("/ingest",f.ingest,payload()).expect(409,{error:"SOURCE_CONFLICT"});
});

test("Bad requests and storage failures do not leak input or database details",async()=>{
  const f = fixture();
  const h = {Authorization:"Bearer "+f.ingest,"Content-Type":"application/json"};
  await f.http.post(root+"/ingest").set(h).send('{"private":').expect(400,{error:"INVALID_DATA"});
  await f.http.post(root+"/ingest").set(h).send(JSON.stringify({body:"x".repeat(66000)})).expect(413,{error:"TOO_LARGE"});
  f.store.grant = async()=>{throw Error("sensitive database error");};
  await f.device("/device/ticket",f.view).expect(503,{error:"HR_UNAVAILABLE"});
});

test("Public login attempts are bounded and reset after one minute",async()=>{
  const f = fixture();
  for(let i=0;i<10;i++) await f.exchange("bad").expect(403);
  await f.exchange("bad").expect(429);
  f.advance(60001);
  await f.exchange("bad").expect(403);
});

test("Time ranges are real inclusive dates of at most 31 days",()=>{
  assert.ok(interval({from:"2024-01-30",to:"2024-02-29"}));
  for (const q of [{from:"2024-02-01",to:"2024-03-03"},{from:"2023-02-29",to:"2023-03-01"},
    {from:"2024-02-11",to:"2024-02-10"},{from:"2024-02-01",to:"2024-02-10",employee:"any"}])
    assert.equal(interval(q),null);
  assert.deepEqual(clock.preset("2024-01","cross"),["2023-12-26","2024-01-10"]);
  assert.deepEqual(clock.preset("2024-02","month"),["2024-02-01","2024-02-29"]);
  assert.equal(clock.thai("2024-02-29",true),"29 กุมภาพันธ์ 2567");
});

test("CSV and API identifiers have distinct, validated namespaces",()=>{
  assert.ok(batch(payload({...event,id:"csv.20240211080000"})));
  assert.ok(batch(payload(event)));
  for(const e of [{...event,id:"csv.20240211080001"},{...event,id:1},{...event,id:"0001"},
    {...event,punch_time:"2023-02-29 08:00:00"},{...event,state:"=1+2"},{...event,state:"Check In\n"},
    {...event,punch_time:"2024-01-12 23:60:22"},{...event,upload_time:null}]) assert.equal(batch(payload(e)),null);
  assert.equal(batch({version:1,events:[event,event]}),null);
  assert.equal(batch({version:1,events:[event,{...event,id:"1000"}]}),null);
  assert.equal(batch({version:1,events:Array(251).fill(event)}),null);
});

test("Local readers support quoted UTF-8 CSV and discard all employee and device identifiers",()=>{
  const compact = "\ufeffDate,Time,Punch State,Device Name,Upload Time\r\n2024-02-11,08:00:00,Check In,\"Unit, \"\"A\"\"\",\r\n";
  const raw = "Employee ID,First Name,Department,Date,Time,Punch State,Area Name,Serial Number,Device Name,Upload Time\n"+
    "77,Demo,Test,2024-02-11,08:00:00,Check In,Example,local-id,Office,\n";
  assert.deepEqual(clock.readCsv(compact),clock.readCsv(raw));
  assert.deepEqual(Object.keys(clock.readCsv(raw)[0]),["date","time","state","uploaded"]);
  assert.throws(()=>clock.readCsv(raw+"78,Demo,Test,2024-02-11,09:00:00,Check In,Example,local-id,Office,\n"));
  for (const item of [compact.replace("Unit","=Unit"),compact.replace("Check In","<b>"),compact.replace("2024","0000"),
    compact.replace("08:00","25:00"),compact+'2024-02-11,08:00:00,Check In,"Unit, ""A""",\n',
    compact.replace('""",','"",'),compact+"invalid\n",compact.replace("Date","Name")])
    assert.throws(()=>clock.readCsv(item));
});

test("A second check-in is never an official exit; ambiguous days and Sundays stay distinct",()=>{
  const rows = clock.demo("2024-02");
  const s = clock.summarize(rows,"2024-02-11","2024-02-25");
  assert.equal(s.rows.length,15);
  assert.equal(s.punches,18);
  assert.equal(s.days,9);
  assert.equal(s.review,4);
  assert.equal(s.candidates,2);
  assert.equal(s.rows[0].weekday,0);
  assert.equal(s.rows[0].last,"17:03:52");
  assert.equal(s.rows[1].last,"");
  assert.equal(s.rows[1].suggested,"17:11:04");
  assert.equal(s.rows[2].kind,"empty");
  assert.equal(s.rows[3].kind,"single");
  assert.equal(s.rows[5].kind,"review");
  const pair = clock.fromServer([event,{...event,punch_time:"2024-02-11 11:59:59"}],"2024-02-11","2024-02-11");
  assert.equal(clock.summarize(pair,"2024-02-11","2024-02-11").rows[0].kind,"review");
  assert.throws(()=>clock.fromServer([event],"2024-02-12","2024-02-20"));
});
