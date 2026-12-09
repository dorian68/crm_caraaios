import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.GUAD_BASE_URL ?? "http://127.0.0.1:3000";
const useProductionPreview = process.env.GUAD_E2E_PRODUCTION === "1";

export default defineConfig({
  testDir: "./e2e",
  workers: 2,
  webServer: {
    command: useProductionPreview ? "npm run start:preview" : "npm run dev",
    url: `${baseURL}/prospects`,
    reuseExistingServer: process.env.CI !== "true",
    timeout: 120_000
  },
  use: {
    baseURL,
    trace: "on-first-retry"
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } }
  ]
});
