"use strict";

const login = document.querySelector("#login");
const loginTitle = document.querySelector("#login-title");
const manage = document.querySelector("#manage");
const main = document.querySelector("main");
const sessionPanel = document.querySelector("#session-panel");
const logout = document.querySelector("#logout");
const ownerHeaderActions = document.querySelector("#owner-header-actions");
const settingsLink = document.querySelector("#settings-link");
const settingsPage = document.querySelector("#owner-settings-page");
const agendaPage = document.querySelector("#owner-agenda");
const ownerSummary = document.querySelector(".landing .summary");
const notice = document.querySelector("#notice");
const overlay = document.querySelector("#action-overlay");
const overlayText = overlay.querySelector(".overlay-text");
const hours = document.querySelector("#hours");
const calendarForm = document.querySelector("#calendar-form");
const calendar = document.querySelector("#calendar");
const calendarScroll = document.querySelector("#calendar-scroll");
const calendarSearch = document.querySelector("#calendar-search");
const calendarResults = document.querySelector("#calendar-results");
const calendarToday = document.querySelector("#calendar-today");
const calendarMode = document.querySelector("#calendar-mode");
const agendaListView = document.querySelector("#agenda-list-view");
const calendarDayView = document.querySelector("#calendar-day-view");
const calendarDay = document.querySelector("#calendar-day");
const calendarDayTitle = document.querySelector("#calendar-day-title");
const calendarDayCount = document.querySelector("#calendar-day-count");
const calendarDayItems = document.querySelector("#calendar-day-items");
const googleCalendarFrame = document.querySelector("#google-calendar-frame");
const googleCalendarOpen = document.querySelector("#google-calendar-open");
const googleCalendarNote = document.querySelector("#google-calendar-note");
const googleSyncStatus = document.querySelector("#google-sync-status");
const blockForm = document.querySelector("#block-form");
const blockTitle = document.querySelector("#block-title");
const stopEdit = document.querySelector("#stop-edit");
const toggle = document.querySelector("#toggle");
const toggleLabel = document.querySelector("#toggle-label");
const shareStatus = document.querySelector("#share-status");
const bookingUrl = document.querySelector("#booking-link").href;
const purposeLabels = new Map([
  ["invoice_submission", "วางบิล"],
  ["product_presentation", "เสนอสินค้า"],
]);

let accepting = false;
let blockId = "";
let bookingWindow;
let activeRange;
let selectedDay;
let calendarEvents = [];
let busy = false;
let noticeTimer = 0;
let overlayTimer = 0;

async function owner(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`/api/boss-appointments/owner${path}`, {
    method, headers, cache: "no-store", credentials: "same-origin", redirect: "error",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (response.ok && data) return data;
  const message = response.status === 401 && path !== "/auth/login" ?
    "กรุณาเข้าสู่ระบบอีกครั้ง" : data?.error;
  throw Object.assign(new Error(message || "ระบบนัดหมายยังไม่พร้อม กรุณาลองใหม่"), { status: response.status });
}

function showNotice(text = "", error = false) {
  clearTimeout(noticeTimer);
  notice.textContent = text;
  notice.hidden = !text;
  notice.classList.toggle("error", error);
  if (text) noticeTimer = setTimeout(() => { notice.hidden = true; }, 5000);
}

function showOverlay() {
  clearTimeout(overlayTimer);
  overlay.classList.remove("done");
  overlayText.textContent = "";
  overlay.hidden = false;
  void overlay.getBoundingClientRect();
}

function finishOverlay(text) {
  overlayText.textContent = text;
  overlay.classList.add("done");
  overlayTimer = setTimeout(() => { overlay.hidden = true; }, 1200);
}

function hideOverlay() {
  clearTimeout(overlayTimer);
  overlay.hidden = true;
  overlay.classList.remove("done");
  overlayText.textContent = "";
}

async function copyBookingLink() {
  try {
    await navigator.clipboard.writeText(bookingUrl);
    shareStatus.textContent = "คัดลอกลิงก์จองนัดแล้ว";
  } catch {
    const link = document.createElement("a");
    link.href = bookingUrl;
    link.textContent = bookingUrl;
    shareStatus.replaceChildren("คัดลอกอัตโนมัติไม่ได้ กดค้างที่ลิงก์เพื่อคัดลอก: ", link);
  }
}

document.querySelector("#copy").addEventListener("click", copyBookingLink);
document.querySelector("#share").addEventListener("click", async () => {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: "จองนัดพบหัวหน้า", url: bookingUrl });
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  await copyBookingLink();
});

function addPeriod({ weekday = 1, start = "09:00", end = "17:00" } = {}) {
  const row = document.querySelector("#weekly-period").content.firstElementChild.cloneNode(true);
  row.querySelector('[name="weekday"]').value = weekday;
  row.querySelector('[name="start"]').value = start;
  row.querySelector('[name="end"]').value = end;
  const gear = row.querySelector(".gear");
  const bin = row.querySelector(".bin");
  const cancel = row.querySelector(".cancel-edit");
  const openActions = opened => {
    gear.hidden = opened;
    bin.hidden = !opened;
    cancel.hidden = !opened;
    gear.setAttribute("aria-expanded", String(opened));
  };
  gear.addEventListener("click", () => openActions(true));
  cancel.addEventListener("click", () => openActions(false));
  bin.addEventListener("click", () => row.remove());
  hours.append(row);
}

function showAccepting(value) {
  accepting = value;
  toggle.classList.toggle("closed", !value);
  toggleLabel.textContent = value ? "สถานะ : เปิดรับนัด" : "สถานะ : ปิดรับนัด";
}

function clearBlockEditor() {
  blockId = "";
  blockForm.reset();
  blockTitle.textContent = "บล็อกวันหรือเวลา";
  stopEdit.hidden = true;
}

function showOwnerPage(scroll = false) {
  const showSettings = !manage.hidden && window.location.hash === "#settings";
  const changed = settingsPage.hidden === showSettings;
  settingsPage.hidden = !showSettings;
  agendaPage.hidden = showSettings;
  ownerSummary.hidden = showSettings;
  if (showSettings) settingsLink.setAttribute("aria-current", "page");
  else settingsLink.removeAttribute("aria-current");
  if (scroll && changed) window.scrollTo(0, 0);
}

function showLogin() {
  login.elements.password.value = "";
  loginTitle.after(notice);
  login.hidden = false;
  manage.hidden = true;
  main.classList.add("login-mode");
  sessionPanel.hidden = true;
  ownerHeaderActions.hidden = true;
  showOwnerPage();
  calendarEvents = [];
  calendarSearch.value = "";
  calendarResults.textContent = "";
  calendarResults.hidden = true;
  calendar.replaceChildren();
  calendarDayItems.replaceChildren();
  selectedDay = undefined;
  showCalendarView(false);
  showGoogleStatus();
  hours.replaceChildren();
  clearBlockEditor();
}

async function run(action, success = "") {
  if (busy) return;
  busy = true;
  login.inert = manage.inert = true;
  showNotice();
  showOverlay();
  const started = Date.now();
  try {
    await action();
    if (!success) {
      hideOverlay();
    } else {
      const remaining = 420 - (Date.now() - started);
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
      finishOverlay(success);
    }
  } catch (error) {
    hideOverlay();
    if (error.status === 401 || manage.hidden) showLogin();
    showNotice(error instanceof TypeError ? "เชื่อมต่อระบบนัดหมายไม่ได้ กรุณาลองใหม่" : error.message, true);
  } finally {
    login.inert = manage.inert = false;
    busy = false;
  }
}

function addDateDays(date, days) {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

const thaiDate = new Intl.DateTimeFormat("th-TH", { dateStyle: "long", timeZone: "Asia/Bangkok" });
const thaiDay = new Intl.DateTimeFormat("th-TH", { dateStyle: "full", timeZone: "Asia/Bangkok" });
const thaiShortDate = new Intl.DateTimeFormat("th-TH", { dateStyle: "medium", timeZone: "Asia/Bangkok" });

function bangkokDate(value) {
  return new Date(`${value.slice(0, 10)}T12:00:00+07:00`);
}

function atLocalTime(value) {
  return `${thaiDate.format(bangkokDate(value))} ${value.slice(11, 16)} น.`;
}

function eventTime(start, end) {
  if (start.slice(0, 10) === end.slice(0, 10)) {
    return `${start.slice(11, 16)}–${end.slice(11, 16)} น.`;
  }
  return `${atLocalTime(start)} ถึง ${atLocalTime(end)}`;
}

function calendarButton(label, action, style = "secondary") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = style;
  button.textContent = label;
  button.addEventListener("click", action);
  return button;
}

function calendarEvent(item, blocked) {
  const card = document.createElement("article");
  card.className = "event";
  const title = document.createElement("h4");
  const time = document.createElement("small");
  title.textContent = blocked ? "บล็อกเวลา" : `${item.name} · ${item.company}`;
  time.textContent = eventTime(item.start, item.end);
  if (blocked) {
    card.append(title, time);
    const actions = document.createElement("div");
    actions.className = "row";
    actions.append(
      calendarButton("แก้ไขช่วงบล็อก", () => {
        blockId = item.id;
        blockForm.elements.start.value = item.start;
        blockForm.elements.end.value = item.end;
        blockTitle.textContent = "แก้ไขช่วงบล็อก";
        stopEdit.hidden = false;
        window.location.hash = "settings";
        showOwnerPage();
        blockForm.elements.start.focus();
      }),
      calendarButton("ยกเลิกบล็อก", () => {
        if (!window.confirm("ยกเลิกช่วงบล็อกนี้หรือไม่?")) return;
        run(async () => {
          await owner(`/blocks/${item.id}`, { method: "DELETE" });
          if (blockId === item.id) clearBlockEditor();
          await refreshCalendar();
        }, "ยกเลิกบล็อกแล้ว");
      }, "danger"),
    );
    card.append(actions);
    return card;
  }

  card.classList.add("booking");
  const main = document.createElement("div");
  main.className = "event-main";
  main.append(title, time);
  const purposes = (item.purposes ?? []).map(purpose => purposeLabels.get(purpose)).filter(Boolean);
  if (purposes.length) {
    const purpose = document.createElement("p");
    purpose.className = "event-purpose";
    const label = document.createElement("strong");
    label.textContent = "มาพบเพื่อ ";
    purpose.append(label, purposes.join(", "));
    main.append(purpose);
  }
  const meta = document.createElement("div");
  meta.className = "event-meta";
  if (item.source === "web") meta.append(eventSource("เว็บ"));
  const phone = document.createElement("span");
  phone.className = "event-phone";
  phone.textContent = `โทร ${item.phone}`;
  meta.append(phone);
  main.append(meta);

  const side = document.createElement("div");
  side.className = "event-side";
  side.append(
    calendarButton("ยกเลิกนัด", () => {
      if (!window.confirm("ยกเลิกนัดนี้หรือไม่?")) return;
      run(async () => {
        await owner(`/bookings/${item.id}/cancel`, { method: "POST" });
        await refreshCalendar();
      }, "ยกเลิกนัดแล้ว");
    }, "danger"),
    callLink(item.phone),
  );

  card.append(main, side);
  return card;
}

function callLink(phone) {
  const link = document.createElement("a");
  link.className = "call-link";
  link.href = `tel:${String(phone).replace(/[^\d+]/g, "")}`;
  link.setAttribute("aria-label", `โทร ${phone}`);
  link.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1.1-.2 1.2.4 2.5.6 3.8.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1-9.4 0-17-7.6-17-17 0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.6.6 3.8.1.4 0 .8-.2 1.1l-2.2 2.2Z"/></svg><span>โทร</span>';
  return link;
}

function eventSource(label) {
  const source = document.createElement("small");
  source.className = "event-source";
  source.textContent = label;
  return source;
}

function addEventSource(card, label) {
  card.append(eventSource(label));
}

function googleCalendarEvent(item) {
  const card = document.createElement("article");
  card.className = "event google";
  const title = document.createElement("h4");
  const time = document.createElement("small");
  title.textContent = item.title;
  if (item.all_day) {
    const start = thaiDate.format(bangkokDate(item.start));
    const last = addDateDays(item.end, -1);
    const end = thaiDate.format(bangkokDate(last));
    time.textContent = item.start === last ? "ทั้งวัน" : `${start} ถึง ${end} · ทั้งวัน`;
  } else {
    time.textContent = eventTime(item.start, item.end);
  }
  card.append(title, time);
  addEventSource(card, "Google Calendar");
  return card;
}

function eventCard({ item, blocked }) {
  return item.source === "google" ? googleCalendarEvent(item) : calendarEvent(item, blocked);
}

function showGoogleStatus(sync) {
  const messages = {
    misconfigured: "ยังตั้งค่าการเชื่อม Google Calendar ไม่ครบ",
    authorization: "อ่าน Google Calendar ไม่ได้ กรุณาตรวจสอบการอนุญาต",
    unavailable: "โหลด Google Calendar ไม่ได้ในขณะนี้",
    partial: "โหลด Google Calendar ได้บางปฏิทินเท่านั้น",
  };
  const parts = [];
  if (messages[sync?.read_status]) parts.push(messages[sync.read_status]);
  if (sync?.pending) parts.push(`รอส่งไป Google ${sync.pending} รายการ`);
  if (sync?.retrying) parts.push(`รอลองส่งใหม่ ${sync.retrying} รายการ`);
  if (sync?.blocked) parts.push(`ต้องตรวจสอบรายการที่ซิงก์ไม่ได้ ${sync.blocked} รายการ`);
  if (sync?.write_status === "unavailable") parts.push("ยังตรวจสถานะการส่งไป Google ไม่ได้");
  googleSyncStatus.textContent = parts.join(" · ");
  googleSyncStatus.hidden = !parts.length;
}

function normalizeSearch(value) {
  return value.normalize("NFKC").toLocaleLowerCase("th-TH")
    .replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - "๐".charCodeAt(0)));
}

function dateSearchText(value) {
  const iso = value.slice(0, 10);
  const [year, month, day] = iso.split("-");
  const buddhistYear = Number(year) + 543;
  const date = bangkokDate(iso);
  return [iso, thaiDate.format(date), thaiShortDate.format(date), thaiDay.format(date),
    `${day}/${month}/${year}`, `${Number(day)}/${Number(month)}/${year}`,
    `${day}/${month}/${buddhistYear}`, `${Number(day)}/${Number(month)}/${buddhistYear}`].join(" ");
}

function searchableEvent({ item, blocked }, from) {
  const startDay = item.start.slice(0, 10);
  const date = startDay < from ? from : startDay;
  const endDay = item.all_day ? addDateDays(item.end, -1) : item.end.slice(0, 10);
  const days = [...new Set([date, startDay, endDay])].map(dateSearchText);
  const searchText = normalizeSearch([item.name, item.company, item.title, ...(blocked ? ["บล็อกเวลา"] : []), ...days].join(" "));
  return { item, blocked, date, searchText };
}

function sizeCalendarScroll() {
  const entries = calendar.querySelectorAll(".event");
  const scrollable = entries.length > 3;
  calendarScroll.classList.toggle("is-scrollable", scrollable);
  if (scrollable) {
    const thirdBottom = entries[2].getBoundingClientRect().bottom;
    const listTop = calendar.getBoundingClientRect().top;
    calendarScroll.style.maxBlockSize = `${Math.ceil(thirdBottom - listTop)}px`;
    calendarScroll.tabIndex = 0;
  } else {
    calendarScroll.style.removeProperty("max-block-size");
    calendarScroll.removeAttribute("tabindex");
  }
}

function renderCalendar(resetScroll = false) {
  const terms = normalizeSearch(calendarSearch.value).trim().split(/\s+/).filter(Boolean);
  const events = calendarEvents.filter(event => terms.every(term => event.searchText.includes(term)));
  const days = document.createDocumentFragment();
  let currentDay;
  let section;
  for (const { item, blocked, date } of events) {
    if (date !== currentDay) {
      currentDay = date;
      section = document.createElement("section");
      section.className = "agenda-day";
      const heading = document.createElement("h3");
      heading.id = `agenda-${date}`;
      const day = document.createElement("time");
      day.dateTime = date;
      day.textContent = thaiDay.format(bangkokDate(date));
      heading.append(day);
      section.setAttribute("aria-labelledby", heading.id);
      section.append(heading);
      days.append(section);
    }
    section.append(eventCard({ item, blocked }));
  }
  if (!events.length) {
    const empty = document.createElement("p");
    empty.className = "agenda-empty muted";
    empty.textContent = terms.length ? "ไม่พบรายการที่ตรงกับคำค้น" : "ไม่มีนัดหรือช่วงบล็อกในช่วงวันที่เลือก";
    days.append(empty);
  }
  calendar.replaceChildren(days);
  const count = `${terms.length ? "พบ" : "ทั้งหมด"} ${events.length} รายการ`;
  calendarResults.textContent = events.length > 3 ? `${count} · เลื่อนดูเพิ่มเติม` : count;
  calendarResults.hidden = !terms.length && events.length <= 3;
  if (resetScroll) calendarScroll.scrollTop = 0;
  sizeCalendarScroll();
}

async function fetchCalendar(from, through) {
  const query = new URLSearchParams({ from, until: addDateDays(through, 1) });
  const {
    bookings, blocks, google_events: googleEvents = [], google_sync: googleSync, google_calendar_id: googleId,
  } = await owner(`/calendar?${query}`);
  showGoogleStatus(googleSync);
  const events = [
    ...bookings.map(item => ({ item, blocked: false })),
    ...blocks.map(item => ({ item, blocked: true })),
    ...googleEvents.map(item => ({ item, blocked: false })),
  ].sort((a, b) => a.item.start.localeCompare(b.item.start));
  return { events, googleId };
}

async function loadCalendar(range = activeRange) {
  const { from, through, preset } = range;
  const { events } = await fetchCalendar(from, through);
  calendarEvents = events.map(event => searchableEvent(event, from));
  renderCalendar(range !== activeRange);
  activeRange = range;
  calendarForm.elements.from.value = from;
  calendarForm.elements.through.value = through;
  calendarToday.setAttribute("aria-pressed", String(preset === "today"));
}

function showCalendarView(show) {
  agendaListView.hidden = show;
  calendarDayView.hidden = !show;
  calendarMode.setAttribute("aria-pressed", String(show));
  calendarToday.setAttribute("aria-pressed", String(show ? selectedDay === bookingWindow.from : activeRange?.preset === "today"));
  if (!show) googleCalendarFrame.removeAttribute("src");
}

function updateGoogleFrame(id, date) {
  googleCalendarOpen.href = `https://calendar.google.com/calendar/r/day/${date.replaceAll("-", "/")}`;
  googleCalendarFrame.hidden = !id;
  if (!id) {
    googleCalendarFrame.removeAttribute("src");
    googleCalendarNote.textContent = "ยังไม่มีปฏิทิน Google ที่เชื่อมกับหน้านี้";
    return;
  }
  const url = new URL("https://calendar.google.com/calendar/embed");
  url.search = new URLSearchParams({
    src: id, mode: "AGENDA", dates: `${date}/${addDateDays(date, 1)}`.replaceAll("-", ""),
    hl: "th", ctz: "Asia/Bangkok", showTitle: "0", showNav: "0", showDate: "0",
    showPrint: "0", showTabs: "0", showCalendars: "0", showTz: "0",
  });
  if (googleCalendarFrame.src !== url.href) googleCalendarFrame.src = url.href;
  googleCalendarNote.textContent = "วาระ Google เริ่มจากวันที่เลือก หากไม่แสดง ให้เปิดใน Google Calendar ด้วยบัญชีที่ได้รับสิทธิ์";
}

async function loadCalendarDay(date) {
  const { events, googleId } = await fetchCalendar(date, date);
  selectedDay = date;
  calendarDay.value = date;
  calendarDayTitle.textContent = thaiDay.format(bangkokDate(date));
  const googleCount = events.filter(({ item }) => item.source === "google").length;
  const blockCount = events.filter(({ blocked }) => blocked).length;
  const bookingCount = events.length - googleCount - blockCount;
  const counts = [`${bookingCount} นัด`];
  if (googleCount) counts.push(`${googleCount} รายการจาก Google Calendar`);
  if (blockCount) counts.push(`${blockCount} ช่วงบล็อก`);
  calendarDayCount.textContent = counts.join(" · ");
  calendarDayItems.replaceChildren(...events.map(eventCard));
  if (!events.length) {
    const empty = document.createElement("p");
    empty.className = "agenda-empty muted";
    empty.textContent = "ไม่มีนัดหรือช่วงบล็อกในวันนี้";
    calendarDayItems.append(empty);
  }
  calendarToday.setAttribute("aria-pressed", String(date === bookingWindow.from));
  updateGoogleFrame(googleId, date);
}

function refreshCalendar() {
  return calendarDayView.hidden ? loadCalendar() : loadCalendarDay(selectedDay);
}

async function loadOwner() {
  const settings = await owner("/settings");
  showAccepting(settings.accepting);
  hours.replaceChildren();
  settings.weekly_hours.forEach(addPeriod);
  bookingWindow = { from: settings.first_date, through: settings.last_date };
  await loadCalendar(bookingWindow);
  main.prepend(notice);
  login.hidden = true;
  manage.hidden = false;
  main.classList.remove("login-mode");
  sessionPanel.hidden = false;
  ownerHeaderActions.hidden = false;
  showOwnerPage();
}

login.addEventListener("submit", (event) => {
  event.preventDefault();
  run(async () => {
    const form = new FormData(login);
    const body = {
      username: form.get("username"),
      password: form.get("password"),
      remember: form.get("remember") === "on",
    };
    try {
      await owner("/auth/login", { method: "POST", body });
    } finally {
      login.elements.password.value = "";
    }
    await loadOwner();
  });
});

logout.addEventListener("click", () => run(async () => {
  await owner("/auth/logout", { method: "POST" });
  showLogin();
  login.inert = false;
  login.elements.username.focus();
}, "ออกจากระบบแล้ว"));
document.querySelector("#add-hour").addEventListener("click", () => addPeriod());
stopEdit.addEventListener("click", clearBlockEditor);
toggle.addEventListener("click", () => {
  toggle.classList.remove("spinning");
  void toggle.offsetWidth;
  toggle.classList.add("spinning");
  run(async () => {
    const updated = await owner("/settings", { method: "PATCH", body: { accepting: !accepting } });
    showAccepting(updated.accepting);
  }, "บันทึกสถานะแล้ว");
});
toggle.addEventListener("animationend", () => toggle.classList.remove("spinning"));

document.querySelector("#hours-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const weekly_hours = [...hours.children].map(row => ({
    weekday: Number(row.querySelector('[name="weekday"]').value),
    start: row.querySelector('[name="start"]').value,
    end: row.querySelector('[name="end"]').value,
  }));
  run(async () => {
    await owner("/settings", { method: "PATCH", body: { weekly_hours } });
  }, "บันทึกเวลารับนัดแล้ว");
});

blockForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(blockForm));
  run(async () => {
    await owner(blockId ? `/blocks/${blockId}` : "/blocks", { method: blockId ? "PUT" : "POST", body });
    clearBlockEditor();
    await refreshCalendar();
  }, "บันทึกช่วงบล็อกแล้ว");
});

calendarForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { from, through } = Object.fromEntries(new FormData(calendarForm));
  if (from > through) {
    showNotice("วันที่สิ้นสุดต้องเป็นวันเดียวกับหรือหลังวันเริ่มต้น", true);
    return;
  }
  run(() => loadCalendar({ from, through }));
});
calendarToday.addEventListener("click", () => run(() => {
  const { from } = bookingWindow;
  if (!calendarDayView.hidden) return loadCalendarDay(from);
  return loadCalendar(activeRange.preset === "today" ? bookingWindow : { from, through: from, preset: "today" });
}));
calendarMode.addEventListener("click", () => run(async () => {
  if (calendarDayView.hidden) {
    await loadCalendarDay(selectedDay || activeRange.from);
    showCalendarView(true);
  } else {
    await loadCalendar();
    showCalendarView(false);
  }
}));
document.querySelector("#calendar-prev").addEventListener("click", () => run(() => loadCalendarDay(addDateDays(selectedDay, -1))));
document.querySelector("#calendar-next").addEventListener("click", () => run(() => loadCalendarDay(addDateDays(selectedDay, 1))));
calendarDay.addEventListener("change", () => {
  const date = calendarDay.value;
  calendarDay.value = selectedDay;
  if (date && date !== selectedDay) run(() => loadCalendarDay(date));
});
calendarSearch.addEventListener("input", () => renderCalendar(true));
new ResizeObserver(sizeCalendarScroll).observe(calendar);
window.addEventListener("hashchange", () => showOwnerPage(true));

run(async () => {
  try {
    await loadOwner();
  } catch (error) {
    if (error.status !== 401) throw error;
    showLogin();
  }
});
