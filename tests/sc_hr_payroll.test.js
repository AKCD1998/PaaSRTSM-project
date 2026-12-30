"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {parseSync}=require("../apps/admin-api/src/hr-clock/payroll");
const A=require("../apps/sc-hr-web/attendance");
const who={start:"2024-01-01",finish:"2024-03-31"};
const e={ref:"a".repeat(64),punch_time:"2024-02-18 08:00:00",state:"Check In",upload_time:""};
const body={version:2,kind:"punches",events:[e],through:"2024-02-18"};
const month={month:"2024-02",corrected:true,off:[18,19,29],blank:[20]};
const packet={version:2,kind:"schedule",months:[month]};
test("A sync packet cannot select a subject, send names, or submit malformed metadata",()=>{
  assert.deepEqual(parseSync(body,who),body);
  assert.equal(parseSync({...body,partial:true},who).partial,true);
  assert.equal(parseSync({...body,partial:"true"},who),null);
  for(const item of [{...body,subject:"other"},{...body,through:"2024-04-20"},{...body,through:"2024-02-11"},
    {...body,events:[]},{...body,events:[e,e]}, {...body,events:[e,{...e,ref:"b".repeat(64)}]},
    ...[{ref:"raw employee id"},{punch_time:"2024-02-30 09:00:00"},{name:"other"},{state:"<i>"},{upload_time:3}]
      .map(x=>({...body,events:[{...e,...x}]}))]) assert.equal(parseSync(item,who),null);
});
test("Rota versions validate calendar dates, gaps, duplicates and the permitted horizon",()=>{
  assert.deepEqual(parseSync(packet,who),packet);
  for(const edit of [{employee:"other"},{off:[30]},{blank:[18]},{off:[3,3]},{off:[6,2]},
    {off:[-1]},{off:["3"]},{corrected:"true"},{month:"2024-06"},{month:"2023-11"},{month:"2024-13"},{off:null}])
    assert.equal(parseSync({...packet,months:[{...month,...edit}]},who),null);
  assert.equal(parseSync({...packet,months:[month,month]},who),null);
});
test("Multiple scans use earliest and latest including short intervals, leaving raw source untouched",()=>{
  const day="2024-02-18";
  const events=Object.freeze(["08:00:52","08:00:09","08:00:31","08:00:12"].map(time=>
    Object.freeze({date:day,time,state:"Check In",uploaded:""})));
  const unchanged=JSON.stringify(events);
  const s=A.payroll(events,day,day);
  assert.deepEqual([s.rows[0].first,s.rows[0].last,s.rows[0].kind],["08:00:09","08:00:52","span"]);
  assert.equal(s.rows[0].events.length,4);
  assert.equal(JSON.stringify(events),unchanged);
  assert.equal(A.payroll([events[0]],day,day).rows[0].last,"");
  const singleOut=A.payroll([{...events[0],state:"Check Out"}],day,day).rows[0];
  assert.equal(singleOut.first,"");
  assert.equal(singleOut.last,events[0].time);
  assert.equal(A.payroll([events[0],events[0]],day,day).rows[0].last,"");
});
test("OFF is based solely on the roster, including when someone clocked in. Missing days stay separate",()=>{
  const events=A.fromServer([e,{...e,punch_time:"2024-02-18 16:00:00"}],"2024-02-18","2024-02-20");
  const r=A.payroll(events,"2024-02-18","2024-02-25",packet);
  assert.equal(r.off,2);
  assert.equal(r.rows[0].kind,"offScan");
  assert.equal(r.rows[0].last,"16:00:00");
  assert.equal(r.rows[1].kind,"off");
  assert.equal(r.rows[2].kind,"noShift");
  assert.equal(r.rows[7].weekday,0);
  assert.equal(r.rows[7].off,false);
  assert.equal(r.review,1);
  assert.equal(A.payroll([],"2024-03-03","2024-03-03",packet).rows[0].kind,"noRoster");
});
test("Two pay periods split correctly at month boundaries for leap days and year rollover",()=>{
  for(const year of [2023,2024,2025,2027,2028])for(let m=1;m<=12;m++)for(const mode of ["pair","sequence"]){
    const key=year+"-"+String(m).padStart(2,"0");
    const [a,b]=A.preset(key,mode);
    const s=A.payroll([],a,b);
    const parts=A.splitPeriods(s.rows,mode);
    assert.equal(parts.length,2);
    assert.equal(parts[0].a,key+"-11");
    assert.equal(parts[0].b,key+"-25");
    assert.ok(parts[1].a.endsWith("-26") && parts[1].b.endsWith("-10"));
    assert.ok(parts[1].rows.length>=13 && parts[1].rows.length<=16);
    assert.deepEqual(parts.flatMap(x=>x.rows.map(y=>y.date)).sort(),s.rows.map(x=>x.date));
    assert.equal(parts[1].b.slice(0,7)===key,mode==="pair");
  }
  assert.deepEqual(A.preset("2024-12","sequence"),["2024-12-11","2025-01-10"]);
  assert.match(A.payPeriod("2024-02-11","2024-02-25"),/ยืนยัน/);
});
