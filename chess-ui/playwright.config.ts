import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./browser",
  outputDir: "./node_modules/.playwright-results",
  use: {
    baseURL: "http://127.0.0.1:4190",
    launchOptions: { executablePath: process.env.CHROMIUM },
  },
  webServer: {
    command: "pnpm start --host 127.0.0.1 --port 4190 --strictPort",
    url: "http://127.0.0.1:4190",
  },
});
