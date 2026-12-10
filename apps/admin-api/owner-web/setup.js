"use strict";

const setup = document.querySelector("#setup");
const notice = document.querySelector("#notice");

setup.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (setup.inert) return;
  const { bootstrap, username, password } = Object.fromEntries(new FormData(setup));
  setup.inert = true;
  notice.hidden = true;
  try {
    const response = await fetch("/api/boss-appointments/owner/auth/setup", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bootstrap.trim()}`,
      },
      body: JSON.stringify({ username, password }),
    });
    if (response.status === 201) {
      setup.reset();
      setup.hidden = true;
      notice.classList.remove("error");
      notice.textContent = "ตั้งบัญชีหัวหน้าแล้ว ไปหน้าล็อกอินเพื่อใช้งานได้เลย";
      return;
    }
    const data = await response.json().catch(() => null);
    notice.classList.add("error");
    notice.textContent = response.status === 401 ? "โทเคนผู้ดูแลไม่ถูกต้อง" :
      data?.error || "ตั้งบัญชีไม่สำเร็จ กรุณาลองใหม่";
  } catch {
    notice.classList.add("error");
    notice.textContent = "เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่";
  } finally {
    setup.elements.bootstrap.value = "";
    setup.elements.password.value = "";
    notice.hidden = false;
    setup.inert = false;
  }
});
