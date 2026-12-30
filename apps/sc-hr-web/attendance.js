/* Shared by the browser and Node's test runner. No storage, DOM or network access. */
(function (root) {
  "use strict";
  const columns = ["Date", "Time", "Punch State", "Device Name", "Upload Time"];
  const rawColumns = ["Employee ID", "First Name", "Department", "Date", "Time", "Punch State",
    "Area Name", "Serial Number", "Device Name", "Upload Time"];
  const months = ["มกราคม","กุมภาพันธ์","มีนาคม","เมษายน","พฤษภาคม","มิถุนายน",
    "กรกฎาคม","สิงหาคม","กันยายน","ตุลาคม","พฤศจิกายน","ธันวาคม"];
  const short = ["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
  const days = ["อาทิตย์","จันทร์","อังคาร","พุธ","พฤหัสบดี","ศุกร์","เสาร์"];
  const labels = { empty: "ไม่มีรายการ", single: "แตะครั้งเดียว", candidate: "รอยืนยันเวลาออก",
    explicit: "ระบุเข้าและออก", review: "ตรวจรายการ", span: "ครั้งแรก–สุดท้าย",
    off: "หยุด (OFF)", offScan: "หยุด · มีสแกน", noShift: "ตารางว่าง", noRoster: "ยังไม่มีตาราง" };
  function check(ok, message) { if (!ok) throw new Error(message); }
  const iso = d => d.toISOString().slice(0, 10);
  const day = s => new Date(s + "T00:00:00Z");
  const plus = (s, n) => iso(new Date(+day(s) + n * 86400000));
  const validDate = d => typeof d === "string" && /^20\d\d-\d\d-\d\d$/.test(d) &&
    Number.isFinite(+day(d)) && iso(day(d)) === d;
  const validTime = t => typeof t === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(t);
  function thai(s, full = false) {
    const [y, m, d] = s.split("-").map(Number);
    return d + " " + (full ? months : short)[m-1] + " " + (y + 543);
  }
  function period(a,b) {
    return a === b ? thai(a,true) : (a.slice(0,7) === b.slice(0,7)
      ? Number(a.slice(-2)) + "–" + thai(b,true) : thai(a) + " – " + thai(b));
  }
  function countDays(a,b) {
    check(validDate(a) && validDate(b) && a <= b, "เลือกวันเริ่มต้นและวันสิ้นสุดให้ถูกต้อง");
    const n = Math.round((day(b) - day(a)) / 86400000) + 1;
    check(n <= 31, "ดูได้ครั้งละไม่เกิน 31 วัน");
    return n;
  }
  function preset(month, range) {
    check(validDate(month + "-01"), "กรุณาเลือกเดือน");
    const last = iso(new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(-2)), 0)));
    if (range === "hr") return [month + "-11",month + "-25"];
    if (range === "pair") return [plus(month+"-01",-1).slice(0,7)+"-26",month+"-25"];
    if (range === "sequence") return [month+"-11",plus(last,1).slice(0,7)+"-10"];
    if (range === "cross") return [plus(month + "-01",-1).slice(0,7) + "-26",month + "-10"];
    return [month + "-01",last];
  }
  function safeText(t) {
    return typeof t === "string" && t.length > 0 && t.length <= 100 && t.trim() === t &&
      !/^[=+@-]|[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufffd]/u.test(t);
  }
  function event(date, time, state, uploaded) {
    check(validDate(date) && validTime(time) && typeof state === "string" &&
      /^[A-Za-z][A-Za-z0-9 ._-]{0,47}$/.test(state) && typeof uploaded === "string" &&
      (uploaded === "" || (uploaded.length === 19 && uploaded[10] === " " &&
        validDate(uploaded.slice(0,10)) && validTime(uploaded.slice(11)))),
      "รูปแบบเวลาหรือสถานะไม่ถูกต้อง กรุณาใช้ CSV ต้นฉบับจาก BioTime");
    return { date, time, state, uploaded };
  }

  // Both supported exports use single-line cells. Reject partial or multiline
  // records, extra fields and ambiguous rows instead of silently dropping them.
  function fields(line) {
    const fail = "รูปแบบ CSV ไม่ถูกต้อง กรุณาตรวจหัวตารางและเครื่องหมายคำพูด";
    check(line.length <= 4096, fail);
    const cells = [];
    let i = 0;
    while (i <= line.length) {
      let cell = "";
      if (line[i] === '"') {
        i++;
        let closed = false;
        while (i < line.length) {
          const ch = line[i++];
          if (ch !== '"') cell += ch;
          else if (line[i] === '"') { cell += '"'; i++; }
          else { closed = true; break; }
        }
        check(closed && (i === line.length || line[i] === ","),fail);
      } else {
        while (i < line.length && line[i] !== ",") {
          check(line[i] !== '"', fail);
          cell += line[i++];
        }
      }
      cells.push(cell);
      check(cells.length <= 10, fail);
      i++;
    }
    return cells;
  }
  function readCsv(text) {
    check(typeof text === "string" && text.length <= 2097152 && !/[\0\ufffd]/.test(text),
      "กรุณาใช้ไฟล์ CSV แบบ UTF-8 ขนาดไม่เกิน 2 MB");
    const input = text.replace(/^\ufeff/,"").replace(/(?:\r?\n)+$/,"").split(/\r?\n/);
    check(input.length > 1 && input.length <= 10001,"ต้องมีข้อมูล 1 ถึง 10,000 แถว");
    const header = fields(input[0]);
    const isHeader = h => h.length === header.length && h.every((v,i) => v === header[i]);
    const raw = isHeader(rawColumns);
    check(raw || isHeader(columns), "เลือก CSV รายคนจาก SC HR ClockBox หรือรายงานรายการลงเวลาจาก BioTime");
    let device, employee, first;
    const seen = new Set();
    const events = input.slice(1).map(line => {
      const row = fields(line);
      check(row.length === header.length,"จำนวนคอลัมน์ไม่ครบ กรุณาตรวจไฟล์");
      if (raw) {
        check(/^[A-Za-z0-9_-]{1,40}$/.test(row[0]) && safeText(row[1]),"ข้อมูลพนักงานในไฟล์ไม่สมบูรณ์");
        employee ??= row[0];
        first ??= row[1];
        check(employee === row[0] && first === row[1],"เลือกไฟล์ของพนักงานคนเดียวเท่านั้น");
      }
      const [d,t,state,unit,uploaded] = raw ? [row[3],row[4],row[5],row[8],row[9]] : row;
      device ??= unit;
      check(safeText(unit) && device === unit,"กรุณาเลือกข้อมูลจากเครื่องลงเวลาเครื่องเดียว");
      const e = event(d,t,state,uploaded);
      check(!seen.has(d+t), "พบรายการเวลาเดียวกันซ้ำ กรุณาตรวจข้อมูลต้นทาง");
      seen.add(d+t);
      return e;
    });
    events.sort((a,b) => (a.date+a.time).localeCompare(b.date+b.time));
    // Employee ID, name, serial, department and terminal never leave the parser.
    return events;
  }
  function fromServer(rows,a,b) {
    countDays(a,b);
    check(Array.isArray(rows) && rows.length <= 10000,"ตรวจสอบรายการจากเซิร์ฟเวอร์ไม่ได้");
    return rows.map(row => {
      const s = row.punch_time;
      check(typeof s === "string" && s.length === 19 && s[10] === " " &&
        s.slice(0,10) >= a && s.slice(0,10) <= b, "ข้อมูลอยู่นอกช่วงที่ขอ");
      return event(s.slice(0,10), s.slice(11), row.state, row.upload_time);
    });
  }
  const seconds = t => t.split(":").reduce((a,b) => a * 60 + Number(b),0);
  function classify(date,events) {
    let first = "", last = "", suggested = "", kind = "empty";
    const [a,b] = events;
    if (events.length === 1) {
      kind = "single";
      if (a.state === "Check In") first = a.time;
      else if (a.state === "Check Out") last = a.time;
      else kind = "review";
    } else if (events.length === 2 && a.state === "Check In" && b.time > a.time &&
        (b.state === "Check Out" || (b.state === "Check In" && seconds(b.time)-seconds(a.time) >= 14400))) {
      first = a.time;
      if (b.state === "Check Out") { last = b.time; kind = "explicit"; }
      else { suggested = b.time; kind = "candidate"; }
    } else if (events.length) kind = "review";
    return {date, events, first, last, suggested, kind, weekday:day(date).getUTCDay()};
  }
  function summarize(events,a,b) {
    const n = countDays(a,b);
    const groups = new Map();
    for (const e of events) {
      if (e.date < a || e.date > b) continue;
      if (!groups.has(e.date)) groups.set(e.date,[]);
      groups.get(e.date).push(e);
    }
    const rows = Array.from({length:n},(_,i) => {
      const d = plus(a,i);
      return classify(d,(groups.get(d) || []).sort((x,y) => x.time.localeCompare(y.time)));
    });
    return {rows, punches:rows.reduce((s,d)=>s+d.events.length,0), days:groups.size,
      review:rows.filter(d=>d.kind!=="empty" && d.kind!=="explicit").length,
      candidates:rows.filter(d=>d.kind==="candidate").length};
  }
  // The personal payroll view derives endpoints without modifying source events.
  function payroll(events,a,b,calendar=null) {
    const base=summarize(events,a,b);
    const rosters=new Map();
    for (const m of calendar?.months || []) {
      check(validDate(m.month+"-01") && !rosters.has(m.month) && typeof m.corrected==="boolean" &&
        [m.off,m.blank].every(list=>Array.isArray(list) && list.every(n=>Number.isInteger(n) && n>=1 &&
          validDate(m.month+"-"+String(n).padStart(2,"0")))) && !m.off.some(x=>m.blank.includes(x)),
        "ตารางงานไม่สมบูรณ์ กรุณาตรวจตารางต้นทาง");
      rosters.set(m.month,m);
    }
    const rows=base.rows.map(d=>{
      const m=rosters.get(d.date.slice(0,7)), n=Number(d.date.slice(-2));
      const off=!!m?.off.includes(n), blank=!!m?.blank.includes(n);
      const first=d.events[0], end=d.events.at(-1);
      const multiple=!!first && first.time!==end.time;
      const oneOut=!multiple && first?.state==="Check Out";
      const kind=off ? (first?"offScan":"off") : multiple ? "span" : first ? "single" :
        blank ? "noShift" : !m && calendar ? "noRoster" : "empty";
      return {...d,kind,off,blank,scheduled:!!m && !off && !blank,
        first:oneOut ? "" : first?.time || "", last:multiple||oneOut ? end.time : "",
        suggested:"", sourceMonth:m?.month || "", corrected:m?.corrected};
    });
    return {...base,rows,calendar,derived:true,candidates:0,
      review:rows.filter(d=>["offScan","single"].includes(d.kind)).length,
      off:rows.filter(d=>d.off).length,
      missing:rows.filter(d=>!d.off && !d.events.length).length};
  }
  function payPeriod(a,b) {
    const month=b.slice(0,7);
    if(a.endsWith("-26") && b.endsWith("-10") && a===preset(month,"cross")[0])
      return "รอบจ่าย "+thai(month+"-15");
    if(a===month+"-11" && b===month+"-25")
      return validDate(month+"-30") ? "รอบจ่าย "+thai(month+"-30") : "รอบปลายเดือน ก.พ. · รอยืนยันวันจ่าย";
    return "ฉบับตรวจสอบ";
  }
  function splitPeriods(rows,mode,maxRows=16) {
    let spans=[rows];
    if(mode==="pair" || mode==="sequence") {
      const boundary=mode==="pair" ? "-11" : "-26";
      const index=rows.findIndex((r,i)=>i>0 && r.date.endsWith(boundary));
      check(index>0,"ตรวจรอบเงินเดือนอีกครั้ง");
      spans=[rows.slice(index),rows.slice(0,index)];
      if(mode==="sequence") spans.reverse();
    }
    return spans.flatMap(group=>{
      const count=Math.ceil(group.length/maxRows), size=Math.ceil(group.length/count);
      return Array.from({length:count},(_,i)=>({rows:group.slice(i*size,(i+1)*size),
        a:group[0].date,b:group.at(-1).date}));
    });
  }
  function demo(month) {
    const list = [
      [11,"07:54:08","Check In"],[11,"17:03:52","Check Out"],
      [12,"08:02:13","Check In"],[12,"17:11:04","Check In"],
      [14,"07:58:10","Check In"],[15,"07:49:33","Check In"],[15,"16:48:06","Check Out"],
      [16,"08:00:32","Check In"],[16,"12:12:40","Break Out"],[16,"17:04:31","Check Out"],
      [18,"07:55:32","Check In"],[18,"16:59:17","Check Out"],
      [21,"08:00:51","Check In"],[21,"17:36:01","Check In"],
      [22,"07:57:22","Check In"],[22,"17:07:58","Check Out"],
      [23,"07:59:10","Check In"],[23,"17:00:04","Check Out"]
    ];
    return list.map(([d,t,state]) => event(month+"-"+d,t,state,""));
  }
  const api = {days,months,short,labels,thai,period,countDays,preset,safeText,readCsv,fromServer,summarize,
    payroll,payPeriod,splitPeriods,demo,plus};
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SCClock = Object.freeze(api);
})(globalThis);
