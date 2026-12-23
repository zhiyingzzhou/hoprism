import { defineConfig, devices } from "@playwright/test";
import baseline, { chromiumSettings } from "./playwright.config";

// Local fixture traffic goes straight to loopback. A closed proxy prevents
// non-Chromium engines from resolving or fetching external resources.
const loopbackOnly = { server: "http://127.0.0.1:1", bypass: "localhost,127.0.0.1,::1" };

export default defineConfig({
  ...baseline,
  testMatch: [
    "**/*.compat.mjs",
    "**/chains.spec.mjs",
    "**/stream-detail.spec.mjs",
    "**/scroll-area.spec.mjs",
    "**/settings-*.spec.mjs",
    "**/dns-override.spec.mjs",
    "**/tun.spec.mjs",
    "**/pwa-deployment.spec.mjs",
  ],
  projects: [
    { name: "chromium", use: chromiumSettings },
    { name: "firefox", use: { browserName: "firefox", launchOptions: { proxy: loopbackOnly } } },
    { name: "webkit", use: { browserName: "webkit", launchOptions: { proxy: loopbackOnly } } },
    {
      name: "mobile",
      testMatch: "**/scroll-area.spec.mjs",
      use: { ...devices["Pixel 7"], ...chromiumSettings },
    },
  ],
});
