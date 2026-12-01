import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "demo/pitch",
  testMatch: "*.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  outputDir: "test-results/pitch",
  reporter: [["list"], ["html", { outputFolder: "playwright-report/pitch", open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3200",
    viewport: { width: 1440, height: 900 },
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "on",
  },
});
