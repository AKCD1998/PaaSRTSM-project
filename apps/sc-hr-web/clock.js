"use strict";

(() => {
  const A = window.SCClock;
  const $ = id => document.getElementById(id);
  const account = /^\/hr\/account\/?$/.test(location.pathname);
  const currentMonth = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0,7);
  const api = "/api/hr-clock/v1";
  const node = (tag, content, cls) => {
    const n = document.createElement(tag);
    if (content !== undefined) n.textContent = content;
    if (cls) n.className = cls;
    return n;
  };
  const cell = (row, label, cls, tag = "td", span = 1) => {
    const item = node(tag,label,cls);
    if (span > 1) item.colSpan = span;
    row.append(item);
    return item;
  };
  let source = "", proof = "", events = [], result, currentRange, expiry = 0, timer, generation = 0;
  const showError = message => {
    $("error").textContent = message;
    $("error").hidden = !message;
    if (message) $("error").scrollIntoView({block:"nearest"});
  };
  function landing(message = "") {
    generation++;
    clearTimeout(timer);
    expiry = 0;
    events = [];
    source = "";
    proof = "";
    currentRange = result = null;
    $("welcome").hidden = account;
    $("signin").hidden = !account;
    $("report").hidden = true;
    $("print").disabled = true;
    $("fileInput").value = $("code").value = $("person").value = "";
    $("only").checked = $("suggestions").checked = false;
    $("summary").textContent = $("hint").textContent = $("mode").textContent = "";
    $("from").value = $("to").value = $("month").value = "";
    for (const id of ["records","sheets","punches","working","review","missing","scheduleStatus","basis","daysOff"]) $(id).replaceChildren();
    $("choose").disabled = $("login").disabled = $("apply").disabled = false;
    showError(message);
  }
  function expire() {
    if (source !== "personal" || Date.now() < expiry) return false;
    landing("หมดเวลาการใช้งาน กรุณาขอรหัสใหม่จาก ClockBox");
    return true;
  }
  async function remote(route, payload, tabProof = proof) {
    if (!account) throw new Error("หน้าเปิดไฟล์ไม่เชื่อมต่อฐานข้อมูล");
    const headers = {"X-SC-HR":"clock"};
    if (tabProof) headers["X-SC-HR-Proof"] = tabProof;
    const opts = {headers, credentials:"same-origin", cache:"no-store", redirect:"error", signal:AbortSignal.timeout(12000)};
    if (payload) {
      headers["Content-Type"] = "application/json";
      opts.method = "POST";
      opts.body = JSON.stringify(payload);
    }
    let response;
    try { response = await fetch(api + route,opts); }
    catch { throw new Error("ติดต่อระบบลงเวลาไม่ได้ กรุณาลองอีกครั้ง"); }
    if (response.status === 403) {
      if (source === "personal") landing("สิทธิ์ดูรายการหมดอายุ กรุณาขอรหัสใหม่");
      throw new Error("รหัสใช้ไม่ได้หรือหมดอายุ กรุณาขอรหัสใหม่จาก ClockBox");
    }
    if (response.status === 429) throw new Error("มีคำขอหลายครั้ง กรุณาลองใหม่ในอีกหนึ่งนาที");
    if (!response.ok) throw new Error("ระบบลงเวลาส่วนตัวยังไม่พร้อมใช้งาน");
    if (response.status === 204) return null;
    return response.json();
  }
  async function leave() {
    const signedIn = source === "personal";
    const previousProof = proof;
    landing();
    window.scrollTo(0,0);
    if (signedIn) {
      $("login").disabled = true;
      try { await remote("/logout",{},previousProof); }
      catch { showError("ปิดข้อมูลบนหน้าจอแล้ว ติดต่อระบบเพื่อยกเลิกเซสชันไม่ได้ เซสชันจะหมดอายุภายใน 15 นาที"); }
      finally { $("login").disabled = false; }
    }
  }
  function resetResult() {
    generation++;
    result = currentRange = null;
    $("summary").textContent = "กดแสดงผลเพื่อดูช่วงวันที่ที่เลือก";
    $("records").replaceChildren();
    $("sheets").replaceChildren();
    for (const k of ["punches","working","review","missing","daysOff"]) $(k).textContent = "—";
    $("scheduleStatus").textContent="";
    $("print").disabled = true;
    $("apply").disabled = false;
    $("hint").textContent = "";
  }
  function setPreset() {
    resetResult();
    showError("");
    if ($("period").value === "manual") return;
    try { [$("from").value,$("to").value] = A.preset($("month").value,$("period").value); }
    catch (err) { showError(err.message); }
  }
  function records() {
    $("records").replaceChildren();
    if (!result) return;
    for (const d of result.rows) {
      if ($("only").checked && !d.events.length) continue;
      const row = node("tr",undefined,d.off ? "dayOff" : "");
      const dt = cell(row);
      dt.append(node("b",Number(d.date.slice(-2))+" "+A.short[Number(d.date.slice(5,7))-1]),
        node("span", A.days[d.weekday], "week"));
      cell(row,d.first || "—","time" + (!d.first ? " empty" : ""));
      cell(row,d.suggested ? d.suggested+"*" : d.last || "—",
        d.suggested ? "time guess" : d.last ? "time" : "time empty");
      cell(row).append(node("span", A.labels[d.kind], "pill "+d.kind));
      const info = cell(row);
      $("records").append(row);
      if (!d.events.length) { info.textContent = "—"; continue; }
      const btn = node("button", "ดู "+d.events.length+" รายการ", "open");
      btn.type = "button";
      const extra = node("tr",undefined,"expand");
      extra.id = "history-"+d.date;
      extra.hidden = true;
      const content = cell(extra,undefined,"","td",5);
      content.append(node("b","ข้อมูลต้นทาง · "+A.thai(d.date,true)));
      for (const e of d.events) {
        const line = node("div",undefined,"log");
        line.append(node("strong",e.time,"time"),node("span",e.state),
          node("span",e.uploaded ? "ระบบรับข้อมูล "+A.thai(e.uploaded.slice(0,10))+" "+e.uploaded.slice(11) : ""));
        content.append(line);
      }
      btn.setAttribute("aria-controls",extra.id);
      btn.setAttribute("aria-expanded","false");
      btn.setAttribute("aria-label","รายการจริง "+A.thai(d.date));
      btn.addEventListener("click",() => {
        extra.hidden = !extra.hidden;
        btn.textContent = extra.hidden ? "ดู "+d.events.length+" รายการ" : "ซ่อนรายการ";
        btn.setAttribute("aria-expanded",String(!extra.hidden));
      });
      info.append(btn);
      $("records").append(extra);
    }
    if (!$("records").childElementCount) {
      const row = node("tr");
      cell(row,"ไม่มีรายการในช่วงนี้","muted","td",5);
      $("records").append(row);
    }
  }
  function calendarLine(result,rows) {
    const cal=result?.calendar;
    if (!cal) return "";
    const months=[...new Set(rows.map(d=>d.date.slice(0,7)))];
    const tags=months.map(key=>{
      const label=A.short[Number(key.slice(5))-1]+" "+(+key.slice(0,4)+543);
      const m=cal.months.find(x=>x.month===key);
      if (!m) return label+" ยังไม่มีตาราง";
      const age=Date.now()-Date.parse(m.checked);
      return label+(m.corrected?" ฉบับแก้ไข":" ฉบับปกติ")+(age>86400000?" (ข้อมูลเดิม)":"");
    });
    return "ตารางงาน  "+tags.join("  ·  ");
  }
  function incomplete(cal,rows) {
    return cal.through<rows.at(-1).date || cal.since>rows[0].date;
  }
  function coverage(result,rows) {
    const cal=result?.calendar;
    if(!cal?.through)return "";
    const checked=cal.checked ? "เช็ก BioTime "+new Date(cal.checked).toLocaleString("th-TH",{
      timeZone:"Asia/Bangkok",day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"
    })+" น." : "ประวัติถึง "+A.thai(cal.through);
    if(cal.since>rows[0].date) return "เริ่มเก็บ "+A.thai(cal.since)+" · ยังไม่ครบช่วง";
    return checked+(incomplete(cal,rows) ? " · ยังไม่ครบช่วง" : "");
  }
  function paper({rows,a,b}, page, pages, name) {
    const sheet = node("section",undefined,"sheet");
    if (source === "demo") sheet.append(node("div","ข้อมูลสมมติ · ใช้ทดสอบเท่านั้น","demoStamp"));
    const meta = node("div",undefined,"paperMeta");
    meta.append(node("strong","SC HR  /  HQ000"),node("span",A.period(a,b)),
      node("span",A.payPeriod(a,b)+"   ·   "+page+"/"+pages));
    const table = node("table",undefined,"paper");
    const cols = node("colgroup");
    for (let i=0; i<8; i++) cols.append(node("col"));
    table.append(cols);
    const head = table.createTHead();
    const title = head.insertRow();
    title.className = "title";
    cell(title,"บันทึกลงเวลาทำงาน","","th",8);
    const subject = head.insertRow();
    subject.className = "who";
    cell(subject,"ชื่อ","","th",3);
    cell(subject,name,"","th",3);
    cell(subject,"หน่วยงาน HQ000","","th",2);
    const headings = head.insertRow();
    const show = $("suggestions").checked;
    for (const v of ["ว","ด","ปี","ชื่อ-นามสกุล","เวลาเข้างาน","ตรวจสอบ",show ? "เวลาออก*" : "เวลาออก","ตรวจสอบ"])
      cell(headings,v,"","th");
    const body = table.createTBody();
    for (const d of rows) {
      const tr = body.insertRow();
      if (d.off) tr.className = "weekend";
      const [y,m,day] = d.date.split("-").map(Number);
      const description = d.off ? (d.events.length?"หยุด (OFF) · มีสแกน":"หยุด (OFF)") :
        (d.events.length ? (d.kind === "review" ? "ตรวจ "+d.events.length+" รายการ" : name) :
           d.blank ? "ตารางว่าง" : d.kind==="noRoster" ? "ยังไม่มีตาราง" : "");
      const tentative = show && d.suggested;
      for (const s of [day,m,y+543,description,d.first,""]) cell(tr,s);
      cell(tr,tentative ? d.suggested+"*" : d.last,tentative ? "tentative" : "");
      cell(tr,"");
    }
    const details = node("div",undefined,"notes");
    if(result.derived){
      const info=node("div",undefined,"paperSummary");
      const scans=rows.filter(d=>d.events.length).length, singles=rows.filter(d=>d.events.length===1).length;
      const off=rows.filter(d=>d.off).length;
      info.append(node("strong","สแกน "+scans+" วัน   ·   ครั้งเดียว "+singles+" วัน"+(result.calendar?"   ·   หยุด "+off+" วัน":"")));
      if(result.calendar) info.append(node("span",coverage(result,rows),incomplete(result.calendar,rows)?"incomplete":""));
      details.append(info,node("div","ใช้สแกนครั้งแรกเป็นเวลาเข้าและครั้งสุดท้ายเป็นเวลาออก วันสแกนครั้งเดียวเว้นช่องที่ขาดให้ตรวจสอบ"));
    }
    if (result.calendar) {
      details.append(node("div",calendarLine(result,rows)+"   ·   ช่องว่างยังใช้สรุปการขาดงานไม่ได้"));
      if (rows.some(d=>d.kind==="offScan")) details.append(node("b","พบการสแกนในวันหยุด โปรดตรวจสอบกับฝ่ายบุคคล"));
    } else details.append(node("div","ไม่มีตารางงานแนบ วันที่ไม่มีรายการยังสรุปว่าขาดงานไม่ได้"));
    if (result.candidates) details.append(node("div",show ?
      "* เวลาที่รอยืนยันมาจาก Check In ครั้งหลังของวัน ยังไม่มี Check Out ที่ยืนยันจากเครื่อง" :
      "เว้นช่องเวลาออกเมื่อพบเพียง Check In กรุณาตรวจสอบเวลาจากรายการต้นทาง"));
    const signs = node("div",undefined,"signatures");
    signs.append(node("span","พนักงาน ..........................................."),
      node("span","ผู้ตรวจสอบ ..........................................."),node("span","วันที่ ........ / ........ / ........"));
    sheet.append(meta,table,details,signs);
    return sheet;
  }
  function preview() {
    $("sheets").replaceChildren();
    $("print").disabled = true;
    if (!result || expire()) return;
    const name = $("person").value.trim();
    if (!result.punches && !result.off) {
      $("hint").textContent = "ไม่พบข้อมูลในช่วงที่เลือก ลองเปลี่ยนรอบหรือวันที่";
      return;
    }
    if (!A.safeText(name) || name.length > 70) {
      $("hint").textContent = "กรอกชื่อและนามสกุลบนใบพิมพ์ก่อนพิมพ์ ข้อมูลชื่อนี้ใช้เฉพาะในหน้านี้";
      return;
    }
    const size = name.length > 42 ? 8 : name.length > 24 ? 12 : 16;
    const parts=A.splitPeriods(result.rows,$("period").value,size);
    const pages=parts.length;
    parts.forEach((part,i)=>$("sheets").append(paper(part,i+1,pages,name)));
    $("hint").textContent = "แบบพิมพ์ A4 จำนวน "+pages+" หน้า · รวมทุกวันในรอบ · เว้นช่องตรวจสอบให้ลงนาม";
    $("print").disabled = false;
  }
  async function apply() {
    if (expire()) return;
    resetResult();
    const revision = generation;
    showError("");
    const a = $("from").value, b = $("to").value;
    $("apply").disabled = true;
    try {
      A.countDays(a,b);
      let rows = events, calendar=null;
      if (source === "personal") {
        const reply = await remote("/payroll?" + new URLSearchParams({from:a,to:b}));
        if (generation !== revision || expire()) return;
        rows = A.fromServer(reply.times,a,b);
        calendar=reply.calendar;
      }
      result = source==="file" ? A.summarize(rows,a,b) : A.payroll(rows,a,b,calendar);
      currentRange = [a,b];
      const parts=A.splitPeriods(result.rows,$("period").value);
      $("summary").textContent = ["pair","sequence"].includes($("period").value) ?
        parts.map(x=>A.period(x.a,x.b)).join("   /   ") : A.period(a,b)+" · "+result.rows.length+" วัน";
      $("basis").textContent=result.derived ? "สแกนหลายครั้ง ใช้เวลาแรกเข้าและเวลาสุดท้ายออก" : "ยึดสถานะจากไฟล์ CSV";
      $("scheduleStatus").textContent=calendar ?
        [calendarLine(result,result.rows),coverage(result,result.rows),"สแกนครั้งเดียวหรือสแกนในวันหยุด ให้ตรวจสอบก่อนส่งบัญชี"].filter(Boolean).join("   ·   ") :
        "ไม่มีตารางงานส่วนตัวในโหมดนี้ วันว่างยังสรุปว่าขาดงานไม่ได้";
      $("punches").textContent = result.punches;
      $("working").textContent = result.days;
      $("review").textContent = result.review;
      $("daysOff").textContent=calendar ? result.off : "—";
      $("missing").textContent = result.missing ?? result.rows.length-result.days;
      $("suggestionChoice").hidden = !result.candidates;
      $("suggestions").disabled = !result.candidates;
      if (!result.candidates) $("suggestions").checked = false;
      records();
      preview();
    } catch (err) {
      if (generation === revision) showError(err.message);
    } finally { if (generation === revision) $("apply").disabled = false; }
  }
  function open(kind, data, month) {
    source = kind;
    events = data;
    $("welcome").hidden = $("signin").hidden = true;
    $("report").hidden = false;
    $("mode").className = kind === "demo" ? "mode example" : "mode";
    $("mode").textContent = {demo:"ข้อมูลสมมติ · สำหรับทดลองเท่านั้น",
      file:"ไฟล์ส่วนตัว · อ่านในเครื่อง",personal:"รายการส่วนตัว · เซสชัน 15 นาที"}[kind];
    $("leave").textContent = kind === "personal" ? "ออกจากระบบ" : kind === "demo" ? "ปิดตัวอย่าง" : "ปิดไฟล์";
    $("person").readOnly = kind === "demo";
    $("person").value = kind === "demo" ? "พนักงานตัวอย่าง" : "";
    $("month").value = month;
    $("period").value = kind === "personal" ? "pair" : kind === "file" && !events.some(e=>e.date.slice(0,7)===month &&
      Number(e.date.slice(-2))>=11 && Number(e.date.slice(-2))<=25) ? "month" : "hr";
    setPreset();
    apply();
    $("reportTitle").focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  async function loadFile(file) {
    if (account || source || !file) return;
    showError("");
    const revision = ++generation;
    $("choose").disabled = true;
    try {
      if (!/\.csv$/i.test(file.name) || file.size > 2097152) throw new Error("กรุณาเลือกไฟล์ CSV ขนาดไม่เกิน 2 MB");
      const rows = A.readCsv(await file.text());
      if (generation !== revision || source) return;
      open("file",rows,rows.at(-1).date.slice(0,7));
    } catch (err) {
      if (generation === revision) showError(err.name === "Error" ? err.message : "ไม่สามารถอ่านไฟล์นี้ได้");
    } finally {
      $("choose").disabled = false;
      $("fileInput").value = "";
    }
  }
  async function login() {
    if (!account || $("login").disabled) return;
    const code = $("code").value.replace(/[\s-]/g,"").toUpperCase();
    $("code").value = "";
    if (!/^[A-HJ-NP-Z2-9]{16}$/.test(code)) return showError("กรุณากรอกรหัสใช้ครั้งเดียว 16 ตัว");
    $("login").disabled = true;
    const revision = ++generation;
    try {
      const signed = await remote("/session",{code});
      if (generation !== revision) return;
      if (!/^[A-Za-z0-9_-]{43}$/.test(signed.proof) || !Number.isInteger(signed.expires_in) || signed.expires_in <= 0)
        throw new Error("ตรวจสอบเซสชันไม่ได้ กรุณาขอรหัสใหม่");
      proof = signed.proof;
      const lifetime = Math.min(900,signed.expires_in) * 1000;
      expiry = Date.now() + lifetime;
      timer = setTimeout(expire,lifetime+100);
      open("personal",[],currentMonth());
    } catch (err) { if (generation === revision) showError(err.message); }
    finally { $("login").disabled = false; }
  }

  $("login").addEventListener("click",login);
  $("code").addEventListener("keydown",e => { if (e.key === "Enter") login(); });
  $("choose").addEventListener("click",() => $("fileInput").click());
  $("fileInput").addEventListener("change",() => loadFile($("fileInput").files[0]));
  $("demo").addEventListener("click",() => {
    const month = currentMonth();
    open("demo",A.demo(month),month);
  });
  for (const type of ["dragover","drop"]) window.addEventListener(type,e => e.preventDefault());
  $("drop").addEventListener("dragover",() => $("drop").classList.add("active"));
  $("drop").addEventListener("dragleave",() => $("drop").classList.remove("active"));
  $("drop").addEventListener("drop",e => {
    $("drop").classList.remove("active");
    if (e.dataTransfer.files.length !== 1) return showError("เลือกไฟล์ CSV ได้ครั้งละหนึ่งไฟล์");
    loadFile(e.dataTransfer.files[0]);
  });
  $("person").addEventListener("input",preview);
  $("only").addEventListener("change",records);
  $("suggestions").addEventListener("change",preview);
  $("leave").addEventListener("click",leave);
  $("apply").addEventListener("click",apply);
  $("print").addEventListener("click",() => { if (!expire() && !$("print").disabled) window.print(); });
  for (const id of ["from","to"]) $(id).addEventListener("input",() => {
    $("period").value = "manual"; resetResult(); showError("");
  });
  for (const id of ["period","month"]) $(id).addEventListener("change",() => {
    if (id === "month" && $("period").value === "manual") $("period").value = "month";
    setPreset();
    if ($("period").value !== "manual" && $("month").value) apply();
  });
  document.addEventListener("visibilitychange",expire);
  window.addEventListener("beforeprint",preview);
  window.addEventListener("pagehide",() => landing());
  landing();
})();
