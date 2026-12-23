import { defineConfig, devices } from "@playwright/test";

const outputDir = process.env.HOPRISM_PLAYWRIGHT_OUTPUT || "test-results";

export const chromiumSettings = {
  browserName: "chromium" as const,
  channel: "chromium",
  launchOptions: {
    args: [
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    ],
  },
};

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: "**/*.spec.mjs",
  outputDir,
  forbidOnly: !!process.env.CI,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  reporter: process.env.GITHUB_ACTIONS
    ? [["list"], ["json", { outputFile: `${outputDir}/report.json` }]]
    : [["list"]],
  use: {
    extraHTTPHeaders: { "X-Hoprism-Request": "1" },
    actionTimeout: 12_000,
    locale: "zh-CN",
    timezoneId: "UTC",
    serviceWorkers: "block",
    reducedMotion: "reduce",
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop",
      testMatch: ["**/*.spec.mjs", "**/*.compat.mjs"],
      use: { ...chromiumSettings, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
    {
      name: "mobile",
      testIgnore: "**/{performance,soak}.spec.mjs",
      use: { ...devices["Pixel 7"], ...chromiumSettings },
    },
  ],
});
