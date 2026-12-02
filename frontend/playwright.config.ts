import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  workers: 1,
  fullyParallel: false,
  use: {
    baseURL: process.env.LAB_URL || "http://127.0.0.1:8787",
    headless: true,
    viewport: { width: 1280, height: 900 },
  },
  reporter: "list",
  timeout: 30000,
});
