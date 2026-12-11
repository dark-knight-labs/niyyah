import { chromium, defineConfig, devices } from "@playwright/test";

/**
 * Browser run of the Overview items (see run.sh, which seeds the API and starts both servers first).
 * run.sh sets E2E_OUT (a local shard's own output dir) and E2E_CDP_URL (E2E_ENGINE=obscura).
 */
const OUT = process.env.E2E_OUT ?? "./out";
const CDP_URL = process.env.E2E_CDP_URL;

if (CDP_URL) {
  // A CDP-only engine (Obscura): the browser fixture's launch() connects to the running server instead.
  const browserType = Object.getPrototypeOf(chromium) as { connectOverCDP: (url: string) => unknown };
  Object.defineProperty(browserType, "launch", { value() { return browserType.connectOverCDP.call(this, CDP_URL); } });
}

export default defineConfig({
  testDir: ".",
  outputDir: `${OUT}/test-results`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["json", { outputFile: `${OUT}/results.json` }]],
  use: {
    baseURL: process.env.E2E_WEB_URL ?? "http://localhost:3017",
    timezoneId: "Asia/Dhaka",
    viewport: { width: 1600, height: 1000 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 1000 } } }],
});
