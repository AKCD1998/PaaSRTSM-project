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
  await expect(page.locator("#toggle")).toContainText("สถานะ : ปิดรับนัด");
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

test("web and Google events are labeled, and Google events remain read-only", async ({ page }) => {
  await page.goto(ownerPage);
  await expect(page.locator("#calendar")).toBeHidden();
  await submitLogin(page, credentials.password);
  const web = page.getByRole("article").filter({ hasText: "Fixture Visitor" });
  await expect(web.locator(".event-source")).toHaveText("เว็บ");
  await expect(web.locator(".event-purpose")).toHaveText("มาพบเพื่อ วางบิล, เสนอสินค้า");
  await expect(web.locator(".event-meta .event-phone")).toContainText("โทร");
  await expect(web.locator(".call-link")).toHaveAttribute("href", /^tel:\d+$/);
  await expect(web.getByRole("button", { name: "ยกเลิกนัด" })).toBeVisible();
  const google = page.getByRole("article").filter({ hasText: "Fixture Google all-day event" });
  await expect(google.locator(".event-source")).toHaveText("Google Calendar");
  await expect(google.locator(".event-purpose")).toHaveCount(0);
  await expect(google).toContainText("ทั้งวัน");
  await expect(google.getByRole("button")).toHaveCount(0);
  await expect(page.locator("#google-sync-status")).toContainText("บางปฏิทิน");
  await expect(page.locator("#google-sync-status")).toContainText("รอส่งไป Google 1 รายการ");
});

test("weekly hour rows keep the delete action behind the gear until it is opened", async ({ page }) => {
  await page.goto(ownerPage);
  await submitLogin(page, credentials.password);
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
