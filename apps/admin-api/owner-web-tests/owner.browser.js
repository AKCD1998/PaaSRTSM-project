import { expect, test } from "@playwright/test";

const site = "http://127.0.0.1:4174";
const ownerPage = "/boss-appointments/owner/";
const bookingUrl = "https://sc-boss-appointments.onrender.com/";
const credentials = { username: "boss-fixture", password: "fixture-password" };

test.beforeEach(async ({ context }) => {
  await context.route(url => url.origin !== site, route => route.abort());
});

async function submitLogin(page, password) {
  await page.getByLabel("ชื่อผู้ใช้").fill(credentials.username);
  await page.getByLabel("รหัสผ่าน").fill(password);
  await page.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
}

const lineSdk = "https://static.line-scdn.net/liff/edge/2/sdk.js";
async function mockLine(page, token, inClient = true) {
  await page.route(lineSdk, route => route.fulfill({
    contentType: "text/javascript",
    body: `window.liff = {
      init: async ({ liffId }) => {
        if (liffId !== "2013130047-iim7y4Qm") throw new Error();
        const state = new URLSearchParams(location.search).get("liff.state");
        if (state) history.replaceState(null, "", state);
      },
      isInClient: () => ${inClient}, isLoggedIn: () => true,
      getAccessToken: () => ${JSON.stringify(token)}
    }`,
  }));
}

test("both staff menu views authenticate from LINE without a password or persistent browser login", async ({ page, context }) => {
  await mockLine(page, "approved-fixture");
  const urls = [];
  page.on("request", req => urls.push(req.url()));
  await page.goto(ownerPage + "line/");
  await expect(page.locator("#owner-today")).toBeVisible();
  await expect(page.locator("#today-agenda")).toContainText("Fixture Visitor");
  await expect(page.locator("#login")).toHaveCount(0);
  await page.locator("#settings-link").click();
  await expect(page.locator("#owner-settings-page")).toBeVisible();
  await expect(page.locator("#test-archive")).toBeHidden();
  await page.goto(ownerPage + "line/?liff.state=" + encodeURIComponent("?view=agenda"));
  await expect(page.locator("#owner-agenda")).toBeVisible();
  await page.locator("#toggle").click();
  await expect(page.locator("#toggle")).toContainText("วันนี้ปิดรับนัด");
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  expect((await context.cookies()).some(cookie => cookie.name === "fixture_owner")).toBe(false);
  expect(urls.some(url => url.includes("approved-fixture") || url.includes("/auth/login"))).toBe(false);
  await page.locator("#logout").click();
  await expect(page.locator("#line-status")).toHaveText("ออกจากระบบแล้ว");
  await expect(page.locator("#manage")).toBeHidden();
  await page.goto(ownerPage);
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
});

test("the authenticated admin can read the archived appointments from settings", async ({ page }) => {
  await mockLine(page, "approved-archive-fixture");
  await page.goto(ownerPage + "line/");
  await page.getByRole("link", { name: "ตั้งค่า", exact: true }).click();
  await page.locator("#test-archive summary").click();
  const archive = page.locator("#test-archive-items");
  await expect(archive).toContainText("Archived Fixture");
  await expect(archive).toContainText("13:00–13:30");
  await page.locator("#logout").click();
  await expect(archive).toBeEmpty();
});

test("the boss can open the web calendar from LINE and resize between narrow and wide views", async ({ page }) => {
  await mockLine(page, "approved-fixture");
  await page.setViewportSize({ width: 344, height: 780 });
  await page.goto(ownerPage + "line/");
  const today = page.getByRole("region", { name: "นัดวันนี้", exact: true });
  const views = page.getByRole("navigation", { name: "มุมมองตารางนัด" });
  const todayView = views.getByRole("link", { name: "วันนี้", exact: true });
  const calendarView = views.getByRole("link", { name: "ปฏิทิน", exact: true });
  const listView = views.getByRole("link", { name: "รายการนัด", exact: true });
  await expect(todayView).toHaveAttribute("aria-current", "page");
  await expect(todayView).toHaveCSS("background-color", "rgb(0, 0, 254)");
  await expect(todayView).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(calendarView).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await calendarView.click();

  const month = page.locator("#calendar-month-view");
  const grid = month.getByRole("table", { name: "ธันวาคม 2569" });
  const detail = month.getByRole("region", { name: /8 ธันวาคม พ\.ศ\. 2569/ });
  const date = month.locator("[data-date='2026-12-08']");
  const name = date.locator(".month-event-name").first();
  await expect(page).toHaveURL(/#calendar-month$/);
  await expect(grid).toBeVisible();
  await expect(today).toBeHidden();
  await expect(calendarView).toHaveAttribute("aria-current", "page");
  await expect(todayView).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(todayView).toHaveCSS("color", "rgb(0, 0, 254)");
  await expect(calendarView).toHaveCSS("background-color", "rgb(0, 0, 254)");
  await expect(calendarView).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(page.locator("#today-link")).toHaveCount(0);
  await expect(name).toBeHidden();
  await date.click();
  await expect(detail).toContainText("Tomorrow Visitor");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(344);

  await page.setViewportSize({ width: 690, height: 780 });
  await expect(name).toBeVisible();
  await expect(date).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(690);

  await page.setViewportSize({ width: 1000, height: 800 });
  const [gridBox, detailBox] = await Promise.all([grid.boundingBox(), detail.boundingBox()]);
  expect(detailBox.x).toBeGreaterThan(gridBox.x + gridBox.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1000);

  await page.reload();
  await expect(grid).toBeVisible();
  await expect(page.locator("#login")).toHaveCount(0);
  await listView.click();
  await expect(page.getByRole("searchbox", { name: "ค้นหาในวาระ" })).toBeVisible();
  await expect(listView).toHaveAttribute("aria-current", "page");
  await todayView.click();
  await expect(today).toBeVisible();
});

test("a forwarded menu URL never inherits the browser password session", async ({ page }) => {
  await page.goto(ownerPage);
  await submitLogin(page, credentials.password);
  await expect(page.locator("#manage")).toBeVisible();
  await mockLine(page, "ordinary-fixture");
  const calls = [];
  page.on("request", req => {
    if (req.url().includes("/api/")) calls.push(new URL(req.url()).pathname.split("/").pop());
  });
  await page.goto(ownerPage + "line/?view=agenda");
  await expect(page.locator("#line-status")).toContainText("ไม่มีสิทธิ์");
  await expect(page.locator("#manage")).toBeHidden();
  await expect(page.locator("#login")).toHaveCount(0);
  expect(calls).toEqual(["line"]);
  await page.goto(ownerPage);
  await expect(page.locator("#manage")).toBeVisible();
});

test("outside LINE the dedicated URL shows instructions and does not start an owner session", async ({ page }) => {
  await mockLine(page, "approved-fixture", false);
  await page.goto(ownerPage + "line/");
  await expect(page.locator("#line-status")).toContainText("เปิดจากแอป LINE");
  await expect(page.locator("#manage")).toBeHidden();
});

test("the sign-in form and sharing actions fit without overlap", async ({ page }, testInfo) => {
  const isMobile = testInfo.project.use.isMobile;
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(ownerPage);

  const login = page.getByRole("form", { name: "เข้าสู่ระบบ" });
  const sharing = page.getByRole("region", { name: "ลิงก์สำหรับผู้แทน" });
  const title = page.getByRole("heading", { level: 1 });
  await expect(login).toBeVisible();
  const [formBox, shareBox, titleBox] = await Promise.all([
    login.boundingBox(), sharing.boundingBox(), title.boundingBox(),
  ]);

  if (isMobile) {
    expect(formBox.y).toBeGreaterThan(titleBox.y + titleBox.height);
    expect(shareBox.y).toBeGreaterThan(formBox.y + formBox.height);
  } else {
    expect(formBox.x).toBeGreaterThan(shareBox.x + shareBox.width);
    expect(shareBox.y - (titleBox.y + titleBox.height)).toBeLessThan(32);
  }
  expect(await page.locator("body").evaluate(body => body.getBoundingClientRect().top)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);
});

test("owner uses a password and stays signed in after refreshing while the session cookie exists", async ({ page, context }) => {
  let loginRequests = 0;
  page.on("request", req => {
    if (new URL(req.url()).pathname.endsWith("/owner/auth/login")) loginRequests += 1;
  });
  await page.goto(ownerPage);
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
  await expect(page.getByLabel(/โทเคน/)).toHaveCount(0);
  await submitLogin(page, "wrong");
  await expect(page.locator("#login #notice")).toHaveText("ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง");
  await submitLogin(page, credentials.password);
  await expect(page.locator("#manage")).toBeVisible();
  await page.reload();
  await expect(page.locator("#manage")).toBeVisible();
  expect(loginRequests).toBe(2);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  await page.locator("#toggle").click();
  await expect(page.locator("#toggle")).toContainText("วันนี้ปิดรับนัด");
  await expect(page.locator("#toggle")).toHaveClass(/closed/);
  await context.clearCookies({ name: "fixture_owner" });
  await page.reload();
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
  await expect(page.locator("#manage")).toBeHidden();
});

test("logout clears access and the share button only shares the representative page", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async data => { window.fixtureShare = data; },
    });
  });
  await page.goto(ownerPage);
  await expect(page.getByRole("textbox", { name: "ลิงก์จองนัดสำหรับผู้แทน" })).toHaveCount(0);
  await page.locator("#share").click();
  expect(await page.evaluate(() => window.fixtureShare?.url)).toBe(bookingUrl);
  await submitLogin(page, credentials.password);
  await expect(page.locator("#manage")).toBeVisible();
  await page.locator("#logout").click();
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
});

test("saving shows the action overlay and settles on a check mark", async ({ page }) => {
  await page.goto(ownerPage);
  await submitLogin(page, credentials.password);
  const overlay = page.locator("#action-overlay");
  await expect(overlay).toBeHidden();
  await page.locator("#toggle").click();
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveClass(/done/);
  await expect(overlay.locator(".overlay-text")).toHaveText("บันทึกสถานะแล้ว");
  await expect(overlay).toBeHidden({ timeout: 6000 });
  await expect(page.locator("#toggle")).toHaveText("วันนี้ปิดรับนัด");
});

test("staff links open an authenticated day agenda grouped by appointment time", async ({ page }, testInfo) => {
  if (testInfo.project.use.isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.setFixedTime(new Date("2026-12-07T12:00:00+07:00"));
  const id = "11111111-1111-4111-8111-111111111111";
  const today = "2026-12-07";
  const visitor = {
    id, name: "Afternoon Visitor", company: "Fixture Company", phone: "0800000000",
    start: `${today}T13:00`, end: `${today}T13:30`,
    purposes: ["invoice_submission", "product_presentation"],
  };
  let dateLoaded;
  await page.route("**/api/boss-appointments/owner/calendar?*", async route => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const params = new URL(route.request().url()).searchParams;
    dateLoaded = [params.get("from"), params.get("until")];
    if (dateLoaded[1] !== "2026-12-08") return route.fulfill({ response });
    const { bookings } = await response.json();
    return route.fulfill({ json: {
      bookings: [...bookings, visitor, { ...visitor, id: "other-visitor", name: "Second Visitor" }],
      blocks: [],
    } });
  });
  await page.goto(`${ownerPage}#today?date=${today}&booking=${id}`);
  await expect(page.getByRole("heading", { name: "นัดวันนี้", exact: true })).toBeHidden();
  await submitLogin(page, credentials.password);

  const agenda = page.getByRole("region", { name: "นัดวันนี้", exact: true });
  await expect(agenda).toBeVisible();
  expect(dateLoaded).toEqual([today, "2026-12-08"]);
  const target = agenda.getByRole("article").filter({ hasText: "Afternoon Visitor" });
  await expect(agenda.getByRole("heading", { level: 3 }).first()).toHaveText("13:00–13:30 น. 2 นัด · นัดถัดไป");
  await expect(agenda.getByRole("article").nth(1)).toContainText("Second Visitor");
  await expect(target).toBeFocused();
  await expect(target.getByText("สำนักงาน เอสซี กรุ๊ป")).toBeVisible();
  await expect(target.getByText("วางบิล", { exact: true })).toBeVisible();
  await expect(target.getByText("เสนอสินค้า", { exact: true })).toBeVisible();
  await expect(target.getByRole("link", { name: "โทร 0800000000" })).toHaveAttribute("href", "tel:0800000000");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);

  await agenda.getByRole("link", { name: "รายการนัด", exact: true }).click();
  await expect(page.locator("#calendar")).toContainText("Tomorrow Visitor");
  await page.getByRole("link", { name: "วันนี้", exact: true }).click();
  await expect(agenda.getByRole("article")).toHaveCount(3);
  await expect(target.getByText("สำนักงาน เอสซี กรุ๊ป")).toBeHidden();
});

test("staff can move an appointment and the old LINE link finds its new date", async ({ page }, testInfo) => {
  if (testInfo.project.use.isMobile) await page.setViewportSize({ width: 320, height: 640 });
  const id = "11111111-1111-4111-8111-111111111111";
  const original = `${ownerPage}#today?date=2026-12-08&booking=${id}`;
  const api = "**/api/boss-appointments/owner";
  const visitor = {
    id, name: "Move Fixture", company: "Fixture Company", phone: "0800000000",
    start: "2026-12-08T13:00", end: "2026-12-08T13:30", purposes: ["invoice_submission"],
  };
  const writes = [];
  await page.route(`${api}/calendar?*`, async route => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const { searchParams } = new URL(route.request().url());
    const inRange = searchParams.get("from") <= visitor.start.slice(0, 10) &&
      visitor.start.slice(0, 10) < searchParams.get("until");
    return route.fulfill({ json: { bookings: inRange ? [visitor] : [], blocks: [] } });
  });
  await page.route(`${api}/bookings/${id}`, route => route.fulfill({ json: visitor }));
  await page.route(`${api}/bookings/${id}/slots?*`, route => route.fulfill({ json: { times: ["13:00", "14:00"] } }));
  await page.route(`${api}/bookings/${id}/reschedule`, route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    visitor.start = `${body.date}T${body.time}`;
    visitor.end = `${body.date}T14:30`;
    return route.fulfill({ json: visitor });
  });
  await page.goto(original);
  await submitLogin(page, credentials.password);
  await page.getByRole("article").filter({ hasText: visitor.name }).getByRole("button", { name: "เลื่อนนัด" }).click();
  const dialog = page.getByRole("dialog", { name: "เลื่อนนัด" });
  await expect(dialog).toBeVisible();
  const newSlots = page.waitForResponse(response => response.url().endsWith(`/bookings/${id}/slots?date=2026-12-09`));
  await dialog.getByLabel("วันที่ใหม่").fill("2026-12-09");
  await newSlots;
  await dialog.getByLabel("เวลาใหม่").selectOption("14:00");
  await dialog.getByRole("button", { name: "บันทึกเวลาใหม่" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#action-overlay")).toContainText("เลื่อนนัดแล้ว");
  expect(writes).toEqual([{ date: "2026-12-09", time: "14:00", expectedStart: "2026-12-08T13:00" }]);
  await page.goto(original);
  await page.reload();
  const moved = page.getByRole("article").filter({ hasText: visitor.name });
  await expect(moved).toBeFocused();
  await expect(page.getByRole("heading", { name: /14:00–14:30/ })).toBeVisible();
});

test("an unscheduled day can take bookings after saving one-day hours", async ({ page }, testInfo) => {
  if (testInfo.project.use.isMobile) await page.setViewportSize({ width: 320, height: 640 });
  let initialSettings;
  let override;
  let settingsWrites = 0;
  await page.route("**/api/boss-appointments/owner/settings", async route => {
    if (route.request().method() === "PATCH") settingsWrites += 1;
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    initialSettings = { ...await response.json(), accepting: true, today_availability: "no_schedule" };
    return route.fulfill({ json: initialSettings });
  });
  await page.route("**/api/boss-appointments/owner/settings/today-hours", route => {
    expect(route.request().method()).toBe("PUT");
    const { date, ...hours } = route.request().postDataJSON();
    expect(date).toBe(initialSettings.first_date);
    override = hours;
    return route.fulfill({ json: { ...initialSettings, today_override: override, today_availability: "open" } });
  });
  await page.goto(ownerPage);
  await submitLogin(page, credentials.password);
  await expect(page.locator("#status-help")).toBeVisible();
  await expect(page.locator("#status-help")).toHaveText("วันนี้ไม่มีตารางรับนัด");
  await expect(page.locator("#toggle")).toBeHidden();
  const open = page.getByRole("button", { name: "เปิดรับนัดเฉพาะวันนี้" });
  const form = page.getByRole("form", { name: "เวลารับนัดเฉพาะวันนี้" });
  await open.click();
  await expect(form).toContainText("7 ธันวาคม");
  await expect(form.getByLabel("เริ่ม")).toBeFocused();
  await expect(page.locator("#hours-form")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);
  await form.getByLabel("เริ่ม").fill("13:00");
  await form.getByLabel("สิ้นสุด").fill("16:00");
  await form.getByRole("button", { name: "บันทึกเวลาเฉพาะวันนี้" }).click();
  await expect(page.locator("#action-overlay")).toHaveClass(/done/);
  await expect(page.locator("#toggle")).toHaveText("วันนี้เปิดรับนัด");
  await expect(page.getByText("เฉพาะวันนี้ 13:00–16:00 น.")).toBeVisible();
  await expect(form).toBeHidden();
  expect(override).toEqual({ start: "13:00", end: "16:00" });
  await page.getByRole("button", { name: "แก้เวลาเฉพาะวันนี้" }).click();
  await expect(form.getByLabel("เริ่ม")).toHaveValue("13:00");
  await form.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await expect(form).toBeHidden();
  expect(settingsWrites).toBe(0);
});

test("the copy button provides a link only when clipboard access is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => { throw new Error("Clipboard unavailable"); } },
    });
  });
  await page.goto(ownerPage);
  await expect(page.locator("#share-status a")).toHaveCount(0);
  await page.locator("#copy").click();
  await expect(page.locator("#share-status a")).toHaveAttribute("href", bookingUrl);
});

test("web appointments can be canceled in the agenda and Google events stay read-only", async ({ page }) => {
  await page.goto(ownerPage);
  await expect(page.locator("#calendar")).toBeHidden();
  await submitLogin(page, credentials.password);
  const web = page.getByRole("article").filter({ hasText: "Fixture Visitor" });
  await expect(web.locator(".event-source")).toHaveText("เว็บ");
  await expect(web.locator(".event-purpose")).toHaveText("มาพบเพื่อ วางบิล, เสนอสินค้า");
  await expect(web.locator(".event-meta .event-phone")).toContainText("โทร");
  await expect(web.locator(".event-meta .event-email")).toHaveText("representative@example.test");
  await expect(web.locator(".call-link")).toHaveAttribute("href", /^tel:\d+$/);
  await expect(web.getByRole("button", { name: "ยกเลิกนัด" })).toBeVisible();
  const google = page.getByRole("article").filter({ hasText: "Fixture Google all-day event" });
  await expect(google.locator(".event-source")).toHaveText("Google Calendar");
  await expect(google.locator(".event-purpose")).toHaveCount(0);
  await expect(google).toContainText("ทั้งวัน");
  await expect(google.getByRole("button")).toHaveCount(0);
  await expect(page.locator("#google-sync-status")).toContainText("บางปฏิทิน");
  await expect(page.locator("#google-sync-status")).toContainText("รอส่งไป Google 1 รายการ");

  let canceled = false;
  await page.route("**/api/boss-appointments/owner/bookings/fixture-booking/cancel", route => {
    expect(route.request().method()).toBe("POST");
    canceled = true;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/boss-appointments/owner/calendar?**", async route => {
    const response = await route.fetch();
    const data = await response.json();
    if (canceled) data.bookings = data.bookings.filter(booking => booking.id !== "fixture-booking");
    await route.fulfill({ response, json: data });
  });
  page.once("dialog", dialog => dialog.accept());
  await web.getByRole("button", { name: "ยกเลิกนัด" }).click();
  await expect(web).toHaveCount(0);
  await expect(google).toBeVisible();
});

test("the agenda shows upcoming days above settings and filters inclusive dates", async ({ page }, testInfo) => {
  if (testInfo.project.use.isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(ownerPage);
  await submitLogin(page, credentials.password);

  const agenda = page.getByRole("region", { name: "ปฏิทินและรายการนัด" });
  const dateBands = agenda.locator(".agenda-day > h4");
  const dateHeadings = dateBands.locator("time");
  const timeline = agenda.getByRole("region", { name: "รายการนัดและช่วงบล็อก" });
  const cards = timeline.getByRole("article");
  const today = agenda.getByRole("link", { name: "วันนี้", exact: true });
  const from = agenda.getByLabel("ตั้งแต่วันที่", { exact: true });
  const through = agenda.getByLabel("ถึงวันที่", { exact: true });
  const load = agenda.getByRole("button", { name: "โหลดรายการ" });
  const search = agenda.getByRole("searchbox", { name: "ค้นหาในวาระ" });
  await expect(agenda.getByRole("button", { name: "ช่วงรับนัด", exact: true })).toHaveCount(0);
  await expect(agenda.getByRole("button", { name: "7 วันข้างหน้า", exact: true })).toHaveCount(0);
  await expect(today).not.toHaveAttribute("aria-current", "page");
  await expect(dateHeadings).toHaveCount(3);
  await expect(dateHeadings.nth(0)).toHaveAttribute("datetime", "2026-12-07");
  await expect(dateHeadings.nth(2)).toHaveAttribute("datetime", "2026-12-15");
  await expect(cards).toHaveCount(4);
  for (const band of await dateBands.all()) {
    await expect(band).toHaveCSS("background-color", "rgb(21, 94, 117)");
  }
  await expect(agenda.getByLabel("วันที่ต้องการดู")).toHaveCount(0);
  await expect(agenda.getByRole("button", { name: "วันก่อนหน้า" })).toHaveCount(0);
  await expect(agenda.getByRole("button", { name: "วันถัดไป" })).toHaveCount(0);
  const [fromBox, throughBox, loadBox, searchBox] = await Promise.all([
    from.boundingBox(), through.boundingBox(), load.boundingBox(), search.boundingBox(),
  ]);
  expect(throughBox.x).toBeGreaterThanOrEqual(fromBox.x + fromBox.width);
  if (testInfo.project.use.isMobile) {
    expect(loadBox.y).toBeGreaterThan(throughBox.y);
  } else {
    const bottoms = [fromBox, throughBox, loadBox, searchBox].map(box => box.y + box.height);
    expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThan(1);
    expect(loadBox.x).toBeGreaterThan(throughBox.x + throughBox.width);
  }
  expect(searchBox.x).toBeGreaterThanOrEqual(loadBox.x + loadBox.width);
  const [filterBox, timelineBox] = await Promise.all([
    agenda.locator("#calendar-form").boundingBox(),
    agenda.locator(".agenda-timeline").boundingBox(),
  ]);
  expect(timelineBox.x).toBeCloseTo(filterBox.x, 0);
  expect(timelineBox.width).toBeCloseTo(filterBox.width, 0);
  const tomorrow = cards.filter({ hasText: "Tomorrow Visitor" });
  await expect(tomorrow).toHaveCount(1);
  await expect(tomorrow.getByRole("link", { name: /โทร/ })).toHaveAttribute("href", "tel:0800000001");
  await expect(tomorrow.getByRole("button", { name: "ยกเลิกนัด" })).toBeVisible();
  await expect(agenda.getByRole("link", { name: "เปิดใน Google Calendar" }))
    .toHaveAttribute("href", "https://calendar.google.com/calendar/r/day/2026/12/07");
  await expect(page.getByRole("heading", { name: "เวลารับนัดประจำสัปดาห์" })).toBeHidden();
  await expect(page.locator("#calendar-period")).toHaveCount(0);

  await today.click();
  const todayPanel = page.getByRole("region", { name: "นัดวันนี้", exact: true });
  await expect(todayPanel).toBeVisible();
  await todayPanel.getByRole("link", { name: "รายการนัด", exact: true }).click();
  await expect(dateHeadings).toHaveCount(3);

  await expect(through).toHaveValue("2027-01-06");
  await from.fill("2026-12-15");
  await from.press("Enter");
  await expect(through).toBeFocused();
  await expect(through).toHaveValue("");
  await expect(dateHeadings).toHaveCount(3);
  await through.press("Enter");
  await expect(today).not.toHaveAttribute("aria-current", "page");
  await expect(dateHeadings).toHaveCount(1);
  await expect(through).toHaveValue("2026-12-15");
  await expect(timeline.getByRole("heading", { name: /Later Visitor/ })).toBeVisible();
  await expect(agenda.getByText("14:00–14:30 น.", { exact: true })).toBeVisible();

  await from.fill("2026-12-08");
  await from.press("Enter");
  await expect(through).toBeFocused();
  await through.fill("2026-12-15");
  await through.press("Enter");
  await expect(tomorrow).toBeVisible();
  await expect(dateHeadings).toHaveCount(2);
  await expect(dateHeadings.first()).toHaveAttribute("datetime", "2026-12-08");
  await expect(dateHeadings.last()).toHaveAttribute("datetime", "2026-12-15");

  await from.fill("2026-12-09");
  await search.fill("Later Visitor");
  await search.press("Enter");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Later Visitor");
  await expect(through).toHaveValue("");
  await search.clear();
  await load.click();
  await expect(through).toHaveValue("2026-12-09");
  await expect(timeline.getByText("ไม่มีนัดหรือช่วงบล็อกตั้งแต่วันที่เลือก")).toBeVisible();
  await expect(cards).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);
});

test("the month shows highlighted bookings and switches back to the native agenda", async ({ page, context }, testInfo) => {
  if (testInfo.project.use.isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await context.route("**/api/boss-appointments/owner/calendar?**", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const range = new URL(route.request().url()).searchParams;
    if (range.get("from") < "2026-12-01" && range.get("until") > "2026-12-08") {
      data.bookings.push(
        { ...data.bookings[1], id: "simultaneous", name: "Another Visitor" },
        { ...data.bookings[1], id: "evening", name: "Evening Visitor", start: "2026-12-08T16:00", end: "2026-12-08T16:30" },
      );
      data.blocks.push({ id: "overnight", start: "2026-12-06T22:00", end: "2026-12-08T00:00" });
    }
    await route.fulfill({ response, json: data });
  });
  await page.goto(ownerPage);
  await submitLogin(page, credentials.password);
  const agenda = page.getByRole("region", { name: "ปฏิทินและรายการนัด" });
  const mode = agenda.getByRole("link", { name: "ปฏิทิน", exact: true });
  const search = agenda.getByRole("searchbox", { name: "ค้นหาในวาระ" });
  const monthView = page.locator("#calendar-month-view");
  await expect(mode).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(mode).toHaveCSS("color", "rgb(0, 0, 254)");
  await search.fill("later visitor");
  await mode.click();
  await expect(search).toBeHidden();
  await expect(monthView.getByRole("table", { name: "ธันวาคม 2569" })).toBeVisible();
  const todayView = agenda.getByRole("link", { name: "วันนี้", exact: true });
  const listToggle = agenda.getByRole("link", { name: "รายการนัด", exact: true });
  const [todayBox, toggleBox] = await Promise.all([todayView.boundingBox(), mode.boundingBox()]);
  expect(Math.abs(todayBox.y - toggleBox.y)).toBeLessThan(1);
  expect(toggleBox.x).toBeGreaterThan(todayBox.x + todayBox.width);
  await expect(monthView.locator("[data-date='2026-12-01']")).toBeVisible();
  await expect(monthView.locator("[data-date='2026-12-31']")).toBeVisible();
  const today = monthView.locator("[data-date='2026-12-07']");
  await expect(today).toHaveAttribute("aria-current", "date");
  await expect(today.locator(".month-event-google")).toContainText("Fixture Google all-day event");
  await expect(today.locator(".month-event-block")).toContainText("ต่อเนื่อง");
  await expect(monthView.getByRole("link", { name: "เปิดใน Google Calendar" }))
    .toHaveAttribute("href", "https://calendar.google.com/calendar/r/month");

  const nextDay = monthView.locator("[data-date='2026-12-08']");
  const preview = nextDay.locator(".month-event").first();
  await expect(preview).toHaveCSS("background-color", "rgb(196, 62, 0)");
  await expect(preview.locator(".month-event-time")).toHaveText("13:00");
  await expect(preview.locator(".month-event-name")).toHaveText("Tomorrow Visitor");
  if (!testInfo.project.use.isMobile) await expect(preview.locator(".month-event-name")).toBeVisible();
  await expect(nextDay.locator(".month-event-more")).toHaveText("+1");
  await expect(nextDay.locator(".month-event-block")).toHaveCount(0);
  await expect(nextDay.locator(".month-event-google")).toHaveCount(0);
  await nextDay.click();
  await expect(nextDay).toHaveAttribute("aria-pressed", "true");
  const day = monthView.getByRole("region", { name: /8 ธันวาคม พ\.ศ\. 2569/ });
  await expect(day.getByRole("heading", { level: 3 })).toBeFocused();
  await expect(day.getByRole("article")).toHaveCount(3);
  const heading = day.getByRole("article").first().locator(".event-heading");
  await expect(heading).toHaveCSS("background-color", "rgb(196, 62, 0)");
  await expect(heading).toContainText("Tomorrow Visitor");
  await expect(heading).toContainText("13:00–13:30");
  await expect(day.getByText("Another Visitor", { exact: false })).toBeVisible();
  await expect(day.getByText("Evening Visitor", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);

  await monthView.getByRole("button", { name: "เดือนถัดไป" }).click();
  await expect(monthView.getByRole("table", { name: "มกราคม 2570" })).toBeVisible();
  await expect(monthView.locator("[data-date='2027-01-01']")).toHaveAttribute("aria-pressed", "true");
  await monthView.getByRole("button", { name: "เดือนก่อนหน้า" }).click();
  await expect(monthView.getByRole("table", { name: "ธันวาคม 2569" })).toBeVisible();
  const monthPicker = monthView.locator("#month-picker");
  const pickerToggle = monthPicker.getByRole("button", { name: "ธันวาคม 2569", exact: true });
  const monthField = monthPicker.getByRole("combobox", { name: "เดือน", exact: true });
  const yearField = monthPicker.getByRole("spinbutton", { name: "ปี พ.ศ.", exact: true });
  await expect(monthField).toBeHidden();
  await pickerToggle.click();
  await expect(pickerToggle).toHaveAttribute("aria-expanded", "true");
  await expect(monthField).toHaveValue("12");
  await expect(yearField).toHaveValue("2569");
  const pickerBox = await monthPicker.locator("form").boundingBox();
  expect(pickerBox.x).toBeGreaterThanOrEqual(0);
  expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(page.viewportSize().width);
  await yearField.press("Escape");
  await expect(monthField).toBeHidden();
  await expect(pickerToggle).toBeFocused();

  await pickerToggle.click();
  await monthField.selectOption("02");
  await yearField.fill("2571");
  await monthPicker.getByRole("button", { name: "ไปยังเดือน", exact: true }).click();
  await expect(monthView.getByRole("table", { name: "กุมภาพันธ์ 2571" })).toBeVisible();
  await expect(monthView.locator("[data-date='2028-02-29']")).toBeVisible();
  await expect(monthField).toBeHidden();
  await monthPicker.getByRole("button", { name: "กุมภาพันธ์ 2571", exact: true }).click();
  await monthPicker.getByRole("button", { name: "เดือนนี้", exact: true }).click();
  await expect(monthView.getByRole("table", { name: "ธันวาคม 2569" })).toBeVisible();
  await expect(today).toHaveAttribute("aria-pressed", "true");

  await listToggle.click();
  await expect(monthView).toBeHidden();
  await expect(search).toHaveValue("later visitor");
  await expect(agenda.locator("iframe")).toHaveCount(0);
  const list = agenda.getByRole("region", { name: "รายการนัดและช่วงบล็อก" });
  await expect(list.getByRole("article")).toHaveCount(1);
  await expect(list.getByRole("heading", { name: /Later Visitor/ })).toBeVisible();
  await mode.click();
  await monthView.locator("[data-date='2026-12-15']").click();
  await expect(monthView.locator("[data-date='2026-12-15']")).toHaveAttribute("aria-pressed", "true");
  await listToggle.click();
  await search.clear();
  await expect(list.getByRole("article")).toHaveCount(1);
  await expect(list.getByRole("heading", { name: /Later Visitor/ })).toBeVisible();
});

test("the agenda scrolls after three entries and searches within the loaded dates", async ({ page }, testInfo) => {
  if (testInfo.project.use.isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(ownerPage);
  await submitLogin(page, credentials.password);

  const results = page.getByRole("region", { name: "รายการนัดและช่วงบล็อก" });
  const cards = results.getByRole("article");
  const search = page.getByRole("searchbox", { name: "ค้นหาในวาระ" });
  await expect(cards).toHaveCount(4);
  await expect(results).toHaveAttribute("tabindex", "0");
  await expect.poll(() => results.evaluate(scroll => {
    const entries = scroll.querySelectorAll(".event");
    const bottom = scroll.getBoundingClientRect().bottom;
    return entries[2].getBoundingClientRect().bottom <= bottom + 1 &&
      entries[3].getBoundingClientRect().top >= bottom &&
      scroll.scrollHeight > scroll.clientHeight;
  })).toBe(true);
  expect(await results.evaluate(scroll => {
    scroll.scrollTop = scroll.scrollHeight;
    return scroll.scrollTop > 0;
  })).toBe(true);

  await search.fill("later visitor");
  await expect(cards).toHaveCount(1);
  await expect(results).not.toHaveAttribute("tabindex");
  expect(await results.evaluate(scroll => scroll.scrollTop)).toBe(0);

  await search.fill("FIXTURE COMPANY");
  await expect(cards).toHaveCount(3);
  await expect(results).not.toHaveAttribute("tabindex");

  await search.fill("๑๕/๑๒/๒๕๖๙");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Later Visitor");

  await search.fill("2026-12-08");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Tomorrow Visitor");

  await search.fill("tomorrow 8 ธ.ค.");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Tomorrow Visitor");
  await page.getByRole("textbox", { name: "ถึงวันที่", exact: true }).fill("2026-12-07");
  await page.getByRole("button", { name: "โหลดรายการ", exact: true }).click();
  await expect(results.getByText("ไม่พบรายการที่ตรงกับคำค้น")).toBeVisible();
  await search.clear();
  await expect(cards).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);
});

test("weekly hour rows keep the delete action behind the gear until it is opened", async ({ page }) => {
  await page.goto(ownerPage);
  await submitLogin(page, credentials.password);
  await page.getByRole("link", { name: "ตั้งค่า", exact: true }).click();
  const row = page.locator(".period-row").first();
  const gear = row.getByRole("button", { name: "ตัวเลือกช่วงเวลา" });
  const bin = row.getByRole("button", { name: "ลบช่วงนี้" });
  const cancel = row.getByRole("button", { name: "ยกเลิกการตั้งค่า" });
  await expect(gear).toBeVisible();
  await expect(bin).toBeHidden();
  await expect(cancel).toBeHidden();
  await gear.click();
  await expect(gear).toBeHidden();
  await expect(bin).toBeVisible();
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(gear).toBeVisible();
  await expect(bin).toBeHidden();
});

test("settings stay separate from the agenda and editing a block opens them", async ({ page, context }, testInfo) => {
  if (testInfo.project.use.isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await context.route("**/api/boss-appointments/owner/calendar?**", async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, blocks: [
      { id: "fixture-block", start: "2026-12-08T10:00", end: "2026-12-08T12:00" },
    ] } });
  });
  await page.goto(ownerPage);
  const settingsLink = page.getByRole("link", { name: "ตั้งค่า", exact: true });
  const settings = page.getByRole("region", { name: "ตั้งค่า", exact: true });
  const agenda = page.getByRole("region", { name: "ปฏิทินและรายการนัด" });
  await expect(settingsLink).toBeHidden();
  await submitLogin(page, credentials.password);
  await expect(agenda).toBeVisible();
  await expect(settings).toBeHidden();
  await expect(settingsLink).toHaveCSS("background-color", "rgb(255, 255, 255)");
  const settingsIcon = settingsLink.locator("svg");
  await expect(settingsIcon.locator("path")).toHaveCount(1);
  await expect(settingsIcon).toHaveCSS("width", "32px");
  await expect(settingsIcon).toHaveCSS("height", "32px");
  await expect(page.getByRole("button", { name: "คัดลอกลิงก์", exact: true })).toHaveCSS("background-color", "rgb(0, 0, 254)");
  await expect(agenda.getByRole("button", { name: "เลื่อนนัด", exact: true }).first()).toHaveCSS("color", "rgb(255, 255, 255)");
  await settingsLink.click();
  await expect(page).toHaveURL(/#settings$/);
  await expect(settingsLink).toHaveAttribute("aria-current", "page");
  await expect(agenda).toBeHidden();
  await expect(settings.getByRole("heading", { name: "เวลารับนัดประจำสัปดาห์" })).toBeVisible();
  await expect(settings.getByRole("heading", { name: "บล็อกวันหรือเวลา" })).toBeVisible();
  if (testInfo.project.use.isMobile) {
    const start = await settings.locator('#block-form [name="start"]').boundingBox();
    const end = await settings.locator('#block-form [name="end"]').boundingBox();
    expect(end.y).toBeGreaterThan(start.y + start.height);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);

  await page.reload();
  await expect(settings).toBeVisible();
  await settings.getByRole("link", { name: "กลับไปตารางนัด" }).click();
  await expect(agenda).toBeVisible();
  await agenda.getByRole("button", { name: "แก้ไขช่วงบล็อก" }).click();
  await expect(settings.getByRole("heading", { name: "แก้ไขช่วงบล็อก" })).toBeVisible();
  await expect(settings.locator('#block-form [name="start"]')).toHaveValue("2026-12-08T10:00");
  await expect(settings.locator('#block-form [name="end"]')).toHaveValue("2026-12-08T12:00");
  await page.goBack();
  await expect(agenda).toBeVisible();
  await expect(settings).toBeHidden();
});
