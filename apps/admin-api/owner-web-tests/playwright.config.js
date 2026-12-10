import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4174";

export default defineConfig({
  testMatch: "**/*.browser.js",
  forbidOnly: Boolean(process.env.CI),
  reporter: "line",
  use: { baseURL, serviceWorkers: "block" },
  projects: [
    { name: "desktop-chromium", use: devices["Desktop Chrome"] },
    { name: "mobile-webkit", use: devices["iPhone 13"] },
  ],
  webServer: {
    command: "node serve.js",
    url: `${baseURL}/boss-appointments/owner/`,
  },
});
