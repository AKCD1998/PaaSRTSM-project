import { expect, test } from "@playwright/test";

const site = "http://127.0.0.1:4174";
const ownerPage = "/boss-appointments/owner/";
const api = "/api/boss-appointments/owner";
const bookingUrl = "https://sc-boss-appointments.onrender.com/";
const credentials = { username: "boss-fixture", password: "fixture-password" };
const cookie = "fixture_owner=session";
const settings = {
  accepting: true, first_date: "2026-12-07", last_date: "2027-01-06",
  weekly_hours: [{ weekday: 1, start: "09:00", end: "17:00" }],
};

async function testApi(context) {
  const state = { authorized: false, expired: false, loginRequests: 0, accepting: true };
  await context.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== site) return route.abort();
    if (!url.pathname.startsWith(`${api}/`)) return route.continue();
    const path = url.pathname.slice(api.length);
    const headers = await req.allHeaders();
    const send = (status, json) => route.fulfill({ status, json });
    if (path === "/auth/login") {
      state.loginRequests += 1;
      const body = req.postDataJSON();
      if (body.username !== credentials.username || body.password !== credentials.password) {
        return send(401, { error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" });
      }
      state.authorized = true;
      return route.fulfill({ status: 204, headers: { "Set-Cookie": `${cookie}; Path=${api}; Max-Age=604800; HttpOnly` } });
    }
    if (path === "/auth/logout") {
      state.authorized = false;
      return route.fulfill({ status: 204, headers: { "Set-Cookie": `fixture_owner=; Path=${api}; Max-Age=0` } });
    }
    if (!state.authorized || state.expired || !headers.cookie?.includes(cookie)) {
      return send(401, { error: "Unauthorized" });
    }
    if (path === "/settings") {
      if (req.method() === "PATCH") state.accepting = req.postDataJSON().accepting;
      return send(200, { ...settings, accepting: state.accepting });
    }
    if (path === "/calendar") return send(200, { bookings: [], blocks: [] });
    return send(404, { error: "Unexpected test request" });
  });
  return state;
}

async function submitLogin(page, password) {
  await page.getByLabel("ชื่อผู้ใช้").fill(credentials.username);
  await page.getByLabel("รหัสผ่าน").fill(password);
  await page.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
}

test("owner uses a password and stays signed in after refreshing until the session expires", async ({ page, context }) => {
  const state = await testApi(context);
  await page.goto(ownerPage);
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
  await expect(page.getByLabel(/โทเคน/)).toHaveCount(0);
  await submitLogin(page, "wrong");
  await expect(page.locator("#notice")).toContainText("ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง");
  await submitLogin(page, credentials.password);
  await expect(page.locator("#manage")).toBeVisible();
  await page.reload();
  await expect(page.locator("#manage")).toBeVisible();
  expect(state.loginRequests).toBe(2);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  await page.locator("#toggle").click();
  await expect(page.locator("#accepting")).toHaveText("ปิดรับนัด");
  state.expired = true;
  await page.reload();
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
  await expect(page.locator("#manage")).toBeHidden();
});

test("logout clears access and the share button only shares the representative page", async ({ page, context }) => {
  await testApi(context);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async data => { window.fixtureShare = data; },
    });
  });
  await page.goto(ownerPage);
  await page.locator("#share").click();
  expect(await page.evaluate(() => window.fixtureShare?.url)).toBe(bookingUrl);
  await submitLogin(page, credentials.password);
  await expect(page.locator("#manage")).toBeVisible();
  await page.locator("#logout").click();
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("รหัสผ่าน")).toBeVisible();
});
