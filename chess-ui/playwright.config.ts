import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./browser",
  outputDir: "./node_modules/.playwright-results",
  use: {
    baseURL: "http://127.0.0.1:4190",
    launchOptions: { executablePath: process.env.CHROMIUM },
  },
  webServer: process.env.REHEARSE ? [] : [{
    command: "node browser/server.mjs",
    url: "http://127.0.0.1:14190/ready",
    gracefulShutdown: {signal:"SIGTERM",timeout:5000},
  },{
    command: "pnpm start --host 127.0.0.1 --port 4190 --strictPort",
    env: { ROYAL_API: "http://127.0.0.1:14190" },
    url: "http://127.0.0.1:4190",
  }],
});
