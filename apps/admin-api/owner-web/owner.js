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
const testArchive = document.querySelector("#test-archive");
const testArchiveStatus = document.querySelector("#test-archive-status");
const testArchiveItems = document.querySelector("#test-archive-items");
const agendaPage = document.querySelector("#owner-agenda");
const agendaHeader = document.querySelector("#agenda-header");
const todayPage = document.querySelector("#owner-today");
const todayHeader = document.querySelector("#today-header");
const ownerViews = document.querySelector("#owner-views");
const todayTitle = document.querySelector("#today-title");
const todayDate = document.querySelector("#today-date");
const todayResults = document.querySelector("#today-results");
const todayAgenda = document.querySelector("#today-agenda");
const ownerSummary = document.querySelector(".landing .summary");
const notice = document.querySelector("#notice");
const overlay = document.querySelector("#action-overlay");
const overlayText = overlay.querySelector(".overlay-text");
const hours = document.querySelector("#hours");
const calendarForm = document.querySelector("#calendar-form");
const calendarFrom = calendarForm.elements.from;
const calendarThrough = calendarForm.elements.through;
const calendar = document.querySelector("#calendar");
const calendarScroll = document.querySelector("#calendar-scroll");
const calendarSearch = document.querySelector("#calendar-search");
const calendarResults = document.querySelector("#calendar-results");
const agendaListView = document.querySelector("#agenda-list-view");
const agendaGoogleLink = document.querySelector(".agenda-google-link");
const calendarMonthView = document.querySelector("#calendar-month-view");
const monthToday = document.querySelector("#month-today");
const monthTitle = document.querySelector("#calendar-month-title");
const monthPicker = document.querySelector("#month-picker");
const monthPickerToggle = document.querySelector("#month-picker-toggle");
const monthPickerForm = document.querySelector("#month-picker-form");
const monthDays = document.querySelector("#calendar-month-days");
const monthDayTitle = document.querySelector("#month-day-title");
const monthDayEvents = document.querySelector("#month-day-events");
const googleSyncStatus = document.querySelector("#google-sync-status");
const blockForm = document.querySelector("#block-form");
const rescheduleDialog = document.querySelector("#reschedule-dialog");
const rescheduleForm = document.querySelector("#reschedule-form");
const rescheduleDate = rescheduleForm.elements.date;
const rescheduleTime = rescheduleForm.elements.time;
const rescheduleSave = rescheduleForm.querySelector('button[type="submit"]');
const rescheduleStatus = document.querySelector("#reschedule-status");
const closeReschedule = document.querySelector("#close-reschedule");
const blockTitle = document.querySelector("#block-title");
const stopEdit = document.querySelector("#stop-edit");
const toggle = document.querySelector("#toggle");
const toggleLabel = document.querySelector("#toggle-label");
const statusHelp = document.querySelector("#status-help");
const editTodayHours = document.querySelector("#edit-today-hours");
const todayHoursForm = document.querySelector("#today-hours-form");
const todayHoursSummary = document.querySelector("#today-hours-summary");
const todayHoursLabel = document.querySelector("#today-hours-date");
const shareStatus = document.querySelector("#share-status");
const bookingUrl = document.querySelector("#booking-link").href;
const purposeLabels = new Map([
  ["invoice_submission", "วางบิล"],
  ["product_presentation", "เสนอสินค้า"],
]);
const bookingIdPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

let accepting = false;
let todayHoursDate;
let todayOverride;
let editingTodayDate;
let blockId = "";
let bookingWindow;
let activeRange;
let inheritedThrough;
let selectedAgendaDay;
let displayedMonth;
let selectedMonthDay;
let monthEventsByDay = new Map();
let calendarEvents = [];
let busy = false;
let noticeTimer = 0;
let overlayTimer = 0;
let rescheduling;
let slotRequest = 0;
let requestedSlotDate;
let savingReschedule = false;
const lineEntry = /^\/boss-appointments\/owner\/line\/?$/i.test(location.pathname);
const lineGate = document.querySelector("#line-gate");
const lineStatus = document.querySelector("#line-status");
const lineRetry = document.querySelector("#line-retry");
let lineSession;

function showLineGate(message, retry = false) {
  lineSession = undefined;
  lineStatus.textContent = message;
  lineRetry.hidden = !retry;
  lineGate.hidden = false;
  ownerSummary.hidden = true;
}

async function enterFromLine() {
  // Keep the third-party SDK off the username/password entry page.
  login.remove();
  showLineGate("กำลังตรวจสอบบัญชี LINE…");
  try {
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://static.line-scdn.net/liff/edge/2/sdk.js";
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
    await window.liff.init({ liffId: "2013130047-iim7y4Qm" });
    if (!window.liff.isInClient()) return showLineGate("กรุณาเปิดจากแอป LINE บนมือถือ");
    const accessToken = window.liff.isLoggedIn() && window.liff.getAccessToken();
    if (!accessToken) return showLineGate("กรุณาปิดแล้วเปิดตารางนัดจาก LINE อีกครั้ง", true);
    const { session } = await owner("/auth/line", { method: "POST", body: { accessToken } });
    if (!/^[\w-]{43}$/.test(session)) throw new Error();
    lineSession = session;
    // Only read LIFF parameters after init has restored the requested view.
    const view = new URLSearchParams(location.search).get("view");
    const initialPage = { agenda: "#appointments", calendar: "#calendar-month" };
    const currentPage = isTodayPage() || isMonthPage() || ["#settings", "#appointments"].includes(location.hash);
    const hash = currentPage ? location.hash : Object.hasOwn(initialPage, view) ? initialPage[view] : "#today";
    history.replaceState(null, "", location.pathname + hash);
    lineGate.hidden = true;
  } catch (error) {
    if (error.status === 403) return showLineGate("บัญชี LINE นี้ไม่มีสิทธิ์จัดการนัด");
    return showLineGate("ตรวจสอบบัญชี LINE ไม่สำเร็จ กรุณาลองอีกครั้ง", true);
  }
  await run(loadOwner);
}

async function owner(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  if (lineEntry && path !== "/auth/line") {
    if (!lineSession) throw Object.assign(new Error("กรุณาเปิดตารางนัดอีกครั้ง"), { status: 401 });
    headers.Authorization = `LineSession ${lineSession}`;
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`/api/boss-appointments/owner${path}`, {
    method, headers, cache: "no-store", credentials: lineEntry ? "omit" : "same-origin", redirect: "error",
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

const availabilityLabels = {
  open: "วันนี้เปิดรับนัด",
  closed: "วันนี้ปิดรับนัด",
  no_slots: "วันนี้ไม่มีเวลาว่าง",
};

function showAccepting(settings) {
  accepting = settings.accepting;
  todayHoursDate = settings.first_date;
  todayOverride = settings.today_override;
  const todayAvailability = settings.today_availability;
  const noSchedule = todayAvailability === "no_schedule";
  toggle.hidden = noSchedule;
  toggle.classList.toggle("closed", todayAvailability === "closed");
  toggle.classList.toggle("unavailable", todayAvailability !== "open" && todayAvailability !== "closed");
  toggleLabel.textContent = availabilityLabels[todayAvailability] ?? "ตรวจสอบเวลารับนัดวันนี้";
  statusHelp.hidden = !noSchedule;
  editTodayHours.hidden = !noSchedule && !todayOverride;
  editTodayHours.classList.toggle("secondary", Boolean(todayOverride));
  editTodayHours.textContent = todayOverride ? "แก้เวลาเฉพาะวันนี้" : "เปิดรับนัดเฉพาะวันนี้";
  todayHoursSummary.hidden = !todayOverride;
  todayHoursSummary.textContent = todayOverride ? `เฉพาะวันนี้ ${todayOverride.start}–${todayOverride.end} น.` : "";
}

function closeTodayHours() {
  todayHoursForm.hidden = true;
  todayHoursForm.reset();
  editTodayHours.setAttribute("aria-expanded", "false");
}

function clearBlockEditor() {
  blockId = "";
  blockForm.reset();
  blockTitle.textContent = "บล็อกวันหรือเวลา";
  stopEdit.hidden = true;
}

function showOwnerPage(scroll = false) {
  const showSettings = !manage.hidden && window.location.hash === "#settings";
  const showToday = !manage.hidden && isTodayPage();
  const changed = settingsPage.hidden === showSettings || todayPage.hidden === showToday;
  settingsPage.hidden = !showSettings;
  todayPage.hidden = !showToday;
  agendaPage.hidden = showSettings || showToday;
  ownerSummary.hidden = agendaPage.hidden || (!manage.hidden && isMonthPage());
  if (agendaPage.hidden) closeMonthPicker();
  if (!manage.hidden && !showSettings) {
    const header = showToday ? todayHeader : agendaHeader;
    if (ownerViews.parentElement !== header) header.append(ownerViews);
    const current = showToday ? "#today" : isMonthPage() ? "#calendar-month" : "#appointments";
    for (const link of ownerViews.querySelectorAll("a")) {
      if (link.hash === current) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }
  if (showSettings) settingsLink.setAttribute("aria-current", "page");
  else settingsLink.removeAttribute("aria-current");
  if (scroll && changed) window.scrollTo(0, 0);
}

function showLogin(lineMessage) {
  login.elements.password.value = "";
  if (!lineEntry) loginTitle.after(notice);
  login.hidden = lineEntry;
  manage.hidden = true;
  main.classList.add("login-mode");
  sessionPanel.hidden = true;
  ownerHeaderActions.hidden = true;
  testArchive.hidden = true;
  testArchive.open = false;
  testArchiveItems.replaceChildren();
  testArchiveStatus.textContent = "";
  showOwnerPage();
  if (lineEntry) showLineGate(lineMessage || "กรุณาเปิดตารางนัดอีกครั้ง", true);
  calendarEvents = [];
  calendarSearch.value = "";
  calendarResults.textContent = "";
  calendarResults.hidden = true;
  calendar.replaceChildren();
  todayAgenda.replaceChildren();
  todayResults.hidden = true;
  todayDate.textContent = "";
  activeRange = undefined;
  selectedAgendaDay = undefined;
  agendaGoogleLink.href = "https://calendar.google.com/calendar/r";
  displayedMonth = selectedMonthDay = undefined;
  monthEventsByDay.clear();
  monthDays.replaceChildren();
  monthDayEvents.replaceChildren();
  monthDayTitle.textContent = monthTitle.textContent = "";
  showCalendarView(false);
  showGoogleStatus();
  hours.replaceChildren();
  clearBlockEditor();
  closeTodayHours();
}

async function run(action, success = "") {
  if (busy) return;
  busy = true;
  login.inert = manage.inert = ownerSummary.inert = true;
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
    login.inert = manage.inert = ownerSummary.inert = false;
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
const thaiMonth = new Intl.DateTimeFormat("th-TH", { month: "long", year: "numeric", timeZone: "Asia/Bangkok" });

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
  const heading = document.createElement("div");
  heading.className = "event-heading";
  heading.append(title, time);
  main.append(heading);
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
  if (item.email) {
    const email = document.createElement("span");
    email.className = "event-email";
    email.textContent = item.email;
    meta.append(email);
  }
  main.append(meta);

  const side = document.createElement("div");
  side.className = "event-side";
  side.append(
    calendarButton("เลื่อนนัด", () => openReschedule(item), "secondary"),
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

function isTodayPage() {
  return /^#today(?:\?|$)/.test(window.location.hash);
}

function isMonthPage() {
  return window.location.hash === "#calendar-month";
}

function todayBooking(item) {
  const card = document.createElement("article");
  card.className = "today-booking";
  card.id = `today-booking-${item.id}`;
  card.tabIndex = -1;
  const title = document.createElement("h4");
  title.textContent = item.name;
  const company = document.createElement("p");
  company.className = "muted";
  company.textContent = item.company;
  card.append(title, company);

  const purposes = document.createElement("div");
  purposes.className = "today-purposes";
  for (const value of item.purposes ?? []) {
    if (!purposeLabels.has(value)) continue;
    const badge = document.createElement("span");
    badge.textContent = purposeLabels.get(value);
    purposes.append(badge);
  }
  if (purposes.childElementCount) card.append(purposes);

  const actions = document.createElement("div");
  actions.className = "row";
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "ดูรายละเอียด";
  const location = document.createElement("p");
  location.textContent = "สำนักงาน เอสซี กรุ๊ป";
  const phone = document.createElement("p");
  phone.textContent = `โทร ${item.phone}`;
  details.append(summary, location, phone);
  actions.append(details, calendarButton("เลื่อนนัด", () => openReschedule(item), "secondary"), callLink(item.phone));
  card.append(actions);
  return card;
}

async function loadTodayAgenda(today) {
  const params = new URLSearchParams(window.location.hash.split("?")[1]);
  const date = document.createElement("input");
  date.type = "date";
  date.value = params.get("date") ?? "";
  let day = /^\d{4}-\d{2}-\d{2}$/.test(date.value) && date.value.slice(0, 4) !== "9999" ? date.value : today;
  const requested = params.get("booking");
  const bookingId = bookingIdPattern.test(requested ?? "") ? requested.toLowerCase() : "";
  const loadBookings = async (selectedDay) => {
    const query = new URLSearchParams({ from: selectedDay, until: addDateDays(selectedDay, 1) });
    return (await owner(`/calendar?${query}`)).bookings;
  };
  let bookings = await loadBookings(day);
  if (bookingId && !bookings.some(item => item.id === bookingId)) {
    const booking = await owner(`/bookings/${bookingId}`).catch(error => {
      if (error.status !== 404) throw error;
      return null;
    });
    if (booking && booking.start.slice(0, 10) !== day) {
      day = booking.start.slice(0, 10);
      bookings = await loadBookings(day);
    }
  }
  const now = Date.now();
  const slots = new Map();
  for (const booking of bookings) {
    if (!slots.has(booking.start)) slots.set(booking.start, []);
    slots.get(booking.start).push(booking);
  }
  const starts = [...slots.keys()].sort();
  const remaining = day === today ? starts.filter(start => Date.parse(`${slots.get(start)[0].end}+07:00`) > now) : [];
  const next = remaining.find(start => Date.parse(`${start}+07:00`) > now);
  const ordered = [...remaining, ...starts.filter(start => !remaining.includes(start))];
  const sections = ordered.map(start => {
    const items = slots.get(start);
    const group = document.createElement("section");
    group.className = "today-slot";
    group.classList.toggle("next", start === next);
    const heading = document.createElement("h3");
    heading.textContent = eventTime(start, items[0].end);
    const count = document.createElement("small");
    count.textContent = `${items.length} นัด${start === next ? " · นัดถัดไป" : ""}`;
    heading.append(" ", count);
    group.append(heading, ...items.map(todayBooking));
    return group;
  });
  todayTitle.textContent = day === today ? "นัดวันนี้" : "นัดตามวันที่เลือก";
  todayDate.textContent = thaiDay.format(bangkokDate(day));
  todayAgenda.replaceChildren(...sections);
  const target = bookingId && [...todayAgenda.querySelectorAll(".today-booking")]
    .find(card => card.id === `today-booking-${bookingId}`);
  todayResults.textContent = bookingId && !target ? "นัดนี้ไม่อยู่ในตารางแล้ว" : bookings.length ? "" : "ไม่มีนัดในวันนี้";
  todayResults.hidden = !todayResults.textContent;
  return target;
}

function focusBooking(card) {
  if (!card || todayPage.hidden) return;
  card.querySelector("details").open = true;
  card.focus();
  card.scrollIntoView({ block: "center" });
}

function renderDayEvents(container, events) {
  const items = events.map(eventCard);
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "agenda-empty muted";
    empty.textContent = "ไม่มีนัดหรือช่วงบล็อกในวันนี้";
    items.push(empty);
  }
  container.replaceChildren(...items);
}

function eventDateSpan({ start, end, all_day: allDay }) {
  const endDay = end.slice(0, 10);
  const endsAtMidnight = allDay || /^00:00(?::00)?$/.test(end.slice(11));
  return { first: start.slice(0, 10), last: endsAtMidnight ? addDateDays(endDay, -1) : endDay };
}

function previewTime(item, day) {
  if (item.all_day) return "ทั้งวัน";
  return item.start.startsWith(day) ? item.start.slice(11, 16) : "ต่อเนื่อง";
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
  const { first, last } = eventDateSpan(item);
  const date = first < from ? from : first;
  const days = [...new Set([date, first, last])].map(dateSearchText);
  const searchText = normalizeSearch([item.name, item.company, item.title, ...(blocked ? ["บล็อกเวลา"] : []), ...days].join(" "));
  return { item, blocked, first, last, searchText };
}

function sizeCalendarScroll() {
  if (agendaListView.hidden || agendaPage.hidden || manage.hidden) return;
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
  const from = terms.length ? activeRange.from : selectedAgendaDay;
  const events = calendarEvents.filter(event => event.last >= from && terms.every(term => event.searchText.includes(term)));
  const days = document.createDocumentFragment();
  let currentDay;
  let entries;
  for (const event of events) {
    const date = event.first < from ? from : event.first;
    if (date !== currentDay) {
      currentDay = date;
      const section = document.createElement("section");
      section.className = "agenda-day";
      const heading = document.createElement("h4");
      heading.id = `agenda-${date}`;
      const day = document.createElement("time");
      day.dateTime = date;
      day.textContent = thaiDay.format(bangkokDate(date));
      heading.append(day);
      section.setAttribute("aria-labelledby", heading.id);
      entries = document.createElement("ul");
      section.append(heading, entries);
      days.append(section);
    }
    const row = document.createElement("li");
    row.append(eventCard(event));
    entries.append(row);
  }
  if (!events.length) {
    const empty = document.createElement("p");
    empty.className = "agenda-empty muted";
    empty.textContent = terms.length ? "ไม่พบรายการที่ตรงกับคำค้น" : "ไม่มีนัดหรือช่วงบล็อกตั้งแต่วันที่เลือก";
    days.append(empty);
  }
  calendar.replaceChildren(days);
  const firstDay = events[0]?.first > from ? events[0].first : from;
  agendaGoogleLink.href = `https://calendar.google.com/calendar/r/day/${firstDay.replaceAll("-", "/")}`;
  const count = `${terms.length ? "พบ" : "ทั้งหมด"} ${events.length} รายการ`;
  calendarResults.textContent = events.length > 3 ? `${count} · เลื่อนดูเพิ่มเติม` : count;
  calendarResults.hidden = !terms.length && events.length <= 3;
  if (resetScroll) calendarScroll.scrollTop = 0;
  sizeCalendarScroll();
}

async function fetchCalendar(from, until) {
  const query = new URLSearchParams({ from, until });
  const {
    bookings, blocks, google_events: googleEvents = [], google_sync: googleSync,
  } = await owner(`/calendar?${query}`);
  showGoogleStatus(googleSync);
  return [
    ...bookings.map(item => ({ item, blocked: false })),
    ...blocks.map(item => ({ item, blocked: true })),
    ...googleEvents.map(item => ({ item, blocked: false })),
  ].sort((a, b) => a.item.start.localeCompare(b.item.start));
}

async function loadCalendar(range = activeRange, selected = selectedAgendaDay) {
  const { from, through } = range;
  const events = await fetchCalendar(from, addDateDays(through, 1));
  calendarEvents = events.map(event => searchableEvent(event, from));
  const day = selected >= from && selected <= through ? selected : from;
  const resetScroll = range !== activeRange || selectedAgendaDay !== day;
  activeRange = range;
  selectedAgendaDay = day;
  renderCalendar(resetScroll);
  calendarFrom.value = from;
  calendarThrough.value = through;
  inheritedThrough = through;
}

function showCalendarView(show) {
  agendaListView.hidden = show;
  calendarMonthView.hidden = !show;
  if (!show) closeMonthPicker();
}

function agendaRangeForDay(day) {
  if (activeRange && day >= activeRange.from && day <= activeRange.through) return activeRange;
  if (day >= bookingWindow.from && day <= bookingWindow.through) return bookingWindow;
  const days = (bangkokDate(bookingWindow.through) - bangkokDate(bookingWindow.from)) / 86_400_000;
  return { from: day, through: addDateDays(day, days) };
}

function shiftMonth(month, amount) {
  const date = bangkokDate(month);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return date.toISOString().slice(0, 10);
}

function monthEventPreview({ item, blocked }, day) {
  const preview = document.createElement("span");
  preview.className = "month-event";
  if (blocked) preview.classList.add("month-event-block");
  else if (item.source === "google") preview.classList.add("month-event-google");
  const time = document.createElement("span");
  time.className = "month-event-time";
  time.textContent = previewTime(item, day);
  const name = document.createElement("span");
  name.className = "month-event-name";
  name.textContent = blocked ? "บล็อกเวลา" : (item.title ?? item.name);
  preview.append(time, name);
  preview.title = `${time.textContent} ${name.textContent}`;
  return preview;
}

function selectMonthDay(day, moveFocus = false) {
  selectedMonthDay = day;
  for (const button of monthDays.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.date === day));
  }
  monthDayTitle.textContent = thaiDay.format(bangkokDate(day));
  renderDayEvents(monthDayEvents, monthEventsByDay.get(day));
  if (moveFocus) monthDayTitle.focus();
}

async function loadMonth(month, selected = selectedMonthDay) {
  const today = bookingWindow.from;
  const nextMonth = shiftMonth(month, 1);
  const from = addDateDays(month, -bangkokDate(month).getUTCDay());
  const until = addDateDays(nextMonth, (7 - bangkokDate(nextMonth).getUTCDay()) % 7);
  // Fetch the previous day as a booking can start before the grid and end in it.
  const events = await fetchCalendar(addDateDays(from, -1), until);
  const spans = events.map(event => ({ event, ...eventDateSpan(event.item) }));

  const rows = document.createDocumentFragment();
  const byDay = new Map();
  for (let week = from; week < until; week = addDateDays(week, 7)) {
    const row = document.createElement("tr");
    for (let column = 0; column < 7; column++) {
      const day = addDateDays(week, column);
      const dayEvents = spans.filter(({ first, last }) => first <= day && day <= last).map(({ event }) => event);
      byDay.set(day, dayEvents);
      const cell = row.insertCell();
      cell.classList.toggle("outside-month", day < month || day >= nextMonth);
      const button = calendarButton("", () => selectMonthDay(day, true), "month-cell");
      button.dataset.date = day;
      button.setAttribute("aria-label", `${thaiDay.format(bangkokDate(day))} · ${dayEvents.length} รายการ`);
      if (day === today) button.setAttribute("aria-current", "date");
      const number = document.createElement("time");
      number.className = "month-day-number";
      number.dateTime = day;
      number.textContent = String(Number(day.slice(-2)));
      button.append(number, ...dayEvents.slice(0, 2).map(event => monthEventPreview(event, day)));
      if (dayEvents.length > 2) {
        const more = document.createElement("span");
        more.className = "month-event-more";
        more.textContent = `+${dayEvents.length - 2}`;
        more.title = `อีก ${dayEvents.length - 2} รายการ`;
        button.append(more);
      }
      cell.append(button);
    }
    rows.append(row);
  }
  displayedMonth = month;
  closeMonthPicker();
  monthEventsByDay = byDay;
  monthTitle.textContent = thaiMonth.format(bangkokDate(month));
  monthDays.replaceChildren(rows);
  selectMonthDay(selected && byDay.has(selected) ? selected : today >= month && today < nextMonth ? today : month);
}

async function loadAgendaView() {
  if (isMonthPage()) {
    const enteringMonth = calendarMonthView.hidden;
    const day = (enteringMonth ? selectedAgendaDay : selectedMonthDay) ?? bookingWindow.from;
    const month = enteringMonth ? `${day.slice(0, 7)}-01` : displayedMonth;
    await loadMonth(month, day);
    showCalendarView(true);
  } else {
    if (!calendarMonthView.hidden) await loadCalendar(agendaRangeForDay(selectedMonthDay), selectedMonthDay);
    else if (!activeRange) await loadCalendar(bookingWindow);
    showCalendarView(false);
  }
}

async function refreshCalendar() {
  const [settings] = await Promise.all([
    owner("/settings"),
    calendarMonthView.hidden ? loadCalendar() : loadMonth(displayedMonth),
  ]);
  showAccepting(settings);
}

function setRescheduleStatus(message, error = false) {
  rescheduleStatus.textContent = message;
  rescheduleStatus.hidden = !message;
  rescheduleStatus.classList.toggle("reschedule-error", error);
}

async function loadRescheduleSlots() {
  const day = rescheduleDate.value;
  if (day === requestedSlotDate) return;
  requestedSlotDate = day;
  const request = ++slotRequest;
  rescheduleTime.replaceChildren(new Option("เลือกเวลาใหม่", ""));
  rescheduleSave.disabled = rescheduleTime.disabled = true;
  if (!day || !rescheduleDate.validity.valid) {
    setRescheduleStatus("");
    return;
  }
  setRescheduleStatus("กำลังโหลดเวลาว่าง");
  try {
    const { times } = await owner(`/bookings/${rescheduling.id}/slots?date=${day}`);
    if (request !== slotRequest || !rescheduleDialog.open) return;
    const available = times.filter(time => `${day}T${time}` !== rescheduling.start);
    rescheduleTime.append(...available.map(time => new Option(time, time)));
    rescheduleTime.disabled = !available.length;
    setRescheduleStatus(available.length ? "" : "ไม่มีเวลาอื่นให้เลือกในวันนี้");
  } catch (error) {
    if (request === slotRequest && rescheduleDialog.open) {
      requestedSlotDate = undefined;
      setRescheduleStatus(error.message, true);
    }
  }
}

function openReschedule(item) {
  rescheduling = item;
  requestedSlotDate = undefined;
  const day = item.start.slice(0, 10);
  rescheduleDate.min = bookingWindow.from;
  rescheduleDate.max = bookingWindow.through;
  rescheduleDate.value = day >= bookingWindow.from && day <= bookingWindow.through ? day : bookingWindow.from;
  document.querySelector("#reschedule-current").textContent =
    `${item.name} · ${item.company} · เดิม ${thaiDay.format(bangkokDate(day))} ${eventTime(item.start, item.end)}`;
  rescheduleDialog.showModal();
  rescheduleDate.focus();
  loadRescheduleSlots();
}

rescheduleDate.addEventListener("input", loadRescheduleSlots);
rescheduleDate.addEventListener("change", loadRescheduleSlots);
rescheduleTime.addEventListener("change", () => { rescheduleSave.disabled = !rescheduleTime.value; });
closeReschedule.addEventListener("click", () => rescheduleDialog.close());
rescheduleDialog.addEventListener("cancel", event => {
  if (savingReschedule) event.preventDefault();
});
rescheduleForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (savingReschedule || rescheduleSave.disabled) return;
  const id = rescheduling.id;
  const date = rescheduleDate.value;
  const time = rescheduleTime.value;
  const expectedStart = rescheduling.start;
  savingReschedule = true;
  closeReschedule.disabled = rescheduleDate.disabled = rescheduleTime.disabled = rescheduleSave.disabled = true;
  setRescheduleStatus("กำลังบันทึกเวลาใหม่");
  try {
    await owner(`/bookings/${id}/reschedule`, { method: "POST", body: { date, time, expectedStart } });
  } catch (error) {
    setRescheduleStatus(error.message, true);
    return;
  } finally {
    savingReschedule = false;
    closeReschedule.disabled = rescheduleDate.disabled = rescheduleTime.disabled = rescheduleSave.disabled = false;
  }
  rescheduleDialog.close();
  let target;
  await run(async () => {
    if (isTodayPage()) {
      history.replaceState(null, "", `#today?date=${date}&booking=${id}`);
      target = await loadTodayAgenda(bookingWindow.from);
    } else if (!calendarMonthView.hidden) {
      await loadMonth(`${date.slice(0, 7)}-01`, date);
    } else {
      const range = activeRange.from <= date && date <= activeRange.through ? activeRange : { from: date, through: date };
      await loadCalendar(range, date);
    }
  }, "เลื่อนนัดแล้ว");
  focusBooking(target);
});

async function loadOwner() {
  const settings = await owner("/settings");
  testArchive.hidden = !settings.can_view_test_archive;
  showAccepting(settings);
  hours.replaceChildren();
  settings.weekly_hours.forEach(addPeriod);
  bookingWindow = { from: settings.first_date, through: settings.last_date };
  const todayTarget = isTodayPage() ? await loadTodayAgenda(settings.first_date) : null;
  if (!isTodayPage()) await loadAgendaView();
  main.prepend(notice);
  login.hidden = true;
  manage.hidden = false;
  main.classList.remove("login-mode");
  sessionPanel.hidden = false;
  ownerHeaderActions.hidden = false;
  showOwnerPage();
  requestAnimationFrame(() => focusBooking(todayTarget));
}

testArchive.addEventListener("toggle", async () => {
  if (!testArchive.open || testArchive.hidden) return;
  testArchiveStatus.textContent = "กำลังโหลดประวัตินัดทดสอบ…";
  testArchiveItems.replaceChildren();
  try {
    const { bookings } = await owner("/test-archive");
    if (testArchive.hidden) return;
    testArchiveStatus.textContent = bookings.length ? `${bookings.length} รายการ` : "ไม่มีประวัตินัดทดสอบ";
    testArchiveItems.replaceChildren(...bookings.map(booking => {
      const item = document.createElement("li");
      const purposes = booking.purposes.map(purpose => purposeLabels.get(purpose)).filter(Boolean);
      item.textContent = [booking.name, booking.company,
        `${thaiDay.format(bangkokDate(booking.date))} ${booking.start}–${booking.end} น.`,
        ...purposes].join(" · ");
      return item;
    }));
  } catch {
    if (!testArchive.hidden) testArchiveStatus.textContent = "โหลดประวัติไม่สำเร็จ กรุณาปิดแล้วเปิดใหม่";
  }
});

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
  showLogin("ออกจากระบบแล้ว");
  if (lineEntry) return;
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
    showAccepting(updated);
  }, "บันทึกสถานะแล้ว");
});
toggle.addEventListener("animationend", () => toggle.classList.remove("spinning"));

editTodayHours.addEventListener("click", () => {
  if (!todayHoursForm.hidden) {
    closeTodayHours();
    return;
  }
  editingTodayDate = todayHoursDate;
  todayHoursLabel.textContent = thaiDay.format(bangkokDate(editingTodayDate));
  todayHoursForm.elements.start.value = todayOverride?.start ?? "";
  todayHoursForm.elements.end.value = todayOverride?.end ?? "";
  todayHoursForm.hidden = false;
  editTodayHours.setAttribute("aria-expanded", "true");
  todayHoursForm.elements.start.focus();
});

document.querySelector("#cancel-today-hours").addEventListener("click", () => {
  closeTodayHours();
  editTodayHours.focus();
});

todayHoursForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = {
    date: editingTodayDate,
    start: todayHoursForm.elements.start.value,
    end: todayHoursForm.elements.end.value,
  };
  await run(async () => {
    const updated = await owner("/settings/today-hours", { method: "PUT", body });
    showAccepting(updated);
    closeTodayHours();
  }, "เปิดรับนัดเฉพาะวันนี้แล้ว");
  if (!sessionPanel.hidden && todayHoursForm.hidden) editTodayHours.focus();
});

document.querySelector("#hours-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const weekly_hours = [...hours.children].map(row => ({
    weekday: Number(row.querySelector('[name="weekday"]').value),
    start: row.querySelector('[name="start"]').value,
    end: row.querySelector('[name="end"]').value,
  }));
  run(async () => {
    const updated = await owner("/settings", { method: "PATCH", body: { weekly_hours } });
    showAccepting(updated);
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

function clearInheritedThrough() {
  if (calendarThrough.value === inheritedThrough) calendarThrough.value = "";
  inheritedThrough = undefined;
}

function updateCalendarFrom() {
  if (calendarFrom.value !== activeRange.from) clearInheritedThrough();
}

function applyCalendarRange() {
  if (!calendarFrom.reportValidity()) return;
  const from = calendarFrom.value;
  updateCalendarFrom();
  const through = calendarThrough.value || from;
  if (from > through) {
    showNotice("วันที่สิ้นสุดต้องเป็นวันเดียวกับหรือหลังวันเริ่มต้น", true);
    return;
  }
  run(() => loadCalendar({ from, through }, from));
}

calendarFrom.addEventListener("input", updateCalendarFrom);
calendarFrom.addEventListener("change", updateCalendarFrom);
calendarForm.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.isComposing) return;
  const field = event.target;
  if (field !== calendarFrom && field !== calendarThrough && field !== calendarSearch) return;
  event.preventDefault();
  if (event.repeat || field === calendarSearch) return;
  if (field === calendarFrom) {
    if (!calendarFrom.reportValidity()) return;
    clearInheritedThrough();
    calendarThrough.focus();
  } else {
    applyCalendarRange();
  }
}, { capture: true });
calendarForm.addEventListener("submit", event => {
  event.preventDefault();
  applyCalendarRange();
});
document.querySelector("#month-prev").addEventListener("click", () => run(() => loadMonth(shiftMonth(displayedMonth, -1), null)));
document.querySelector("#month-next").addEventListener("click", () => run(() => loadMonth(shiftMonth(displayedMonth, 1), null)));
monthToday.addEventListener("click", async () => {
  closeMonthPicker();
  await run(() => {
    const today = bookingWindow.from;
    if (monthEventsByDay.has(today) && today.startsWith(displayedMonth.slice(0, 7))) selectMonthDay(today);
    else return loadMonth(`${today.slice(0, 7)}-01`, today);
  });
  monthPickerToggle.focus();
});
function closeMonthPicker() {
  monthPickerForm.hidden = true;
  monthPickerToggle.setAttribute("aria-expanded", "false");
}

monthPickerToggle.addEventListener("click", () => {
  if (!monthPickerForm.hidden) {
    closeMonthPicker();
    return;
  }
  const [year, month] = displayedMonth.split("-");
  monthPickerForm.elements.month.value = month;
  monthPickerForm.elements.year.value = Number(year) + 543;
  monthPickerForm.hidden = false;
  monthPickerToggle.setAttribute("aria-expanded", "true");
});
monthPicker.addEventListener("keydown", event => {
  if (event.key !== "Escape" || monthPickerForm.hidden) return;
  event.preventDefault();
  closeMonthPicker();
  monthPickerToggle.focus();
});
document.addEventListener("pointerdown", event => {
  if (!monthPickerForm.hidden && !monthPicker.contains(event.target)) closeMonthPicker();
});
monthPickerForm.addEventListener("submit", async event => {
  event.preventDefault();
  const year = monthPickerForm.elements.year.valueAsNumber - 543;
  const month = `${year}-${monthPickerForm.elements.month.value}-01`;
  closeMonthPicker();
  if (month !== displayedMonth) await run(() => loadMonth(month, null));
  monthPickerToggle.focus();
});
calendarSearch.addEventListener("input", () => renderCalendar(true));
new ResizeObserver(sizeCalendarScroll).observe(calendar);
window.addEventListener("hashchange", async event => {
  if (manage.hidden) return;
  if (isTodayPage()) {
    showOwnerPage(true);
    todayAgenda.replaceChildren();
    todayResults.hidden = true;
    let target;
    await run(async () => {
      const settings = await owner("/settings");
      showAccepting(settings);
      bookingWindow = { from: settings.first_date, through: settings.last_date };
      target = await loadTodayAgenda(settings.first_date);
    });
    focusBooking(target);
  } else if (window.location.hash === "#settings") {
    showOwnerPage(true);
  } else {
    const openingAgenda = agendaPage.hidden;
    await run(async () => {
      try {
        await loadAgendaView();
      } catch (error) {
        history.replaceState(null, "", location.pathname + new URL(event.oldURL).hash);
        throw error;
      }
      showOwnerPage(true);
      if (openingAgenda) document.querySelector("#calendar-title").focus({ preventScroll: true });
    });
  }
});

if (lineEntry) {
  notice.hidden = true;
  lineRetry.addEventListener("click", () => location.reload());
  window.addEventListener("pageshow", event => {
    if (event.persisted) location.reload();
  });
  enterFromLine();
} else {
  run(async () => {
    try {
      await loadOwner();
    } catch (error) {
      if (error.status !== 401) throw error;
      showLogin();
    }
  });
}
