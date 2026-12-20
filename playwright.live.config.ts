import { defineConfig } from "@playwright/test";
import mainConfig from "./playwright.config.ts";

// Scheduled checks that talk to real third-party services. Kept apart from
// playwright.config.ts: `npm run e2e` (which gates the production deploy) only
// matches `e2e/**/*.spec.ts`, and these files are neither under `e2e/` nor named
// `*.spec.ts`, so a Google outage can never block a deploy.
export default defineConfig({
  ...mainConfig,
  testDir: "./e2e-live",
  testMatch: "**/*.live.ts",
});
