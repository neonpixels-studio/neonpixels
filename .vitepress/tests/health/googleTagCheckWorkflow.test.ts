import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import liveConfig from "../../../playwright.live.config.ts";
import mainConfig from "../../../playwright.config.ts";

// Line-scoped YAML assertions, as in securityWorkflow.test.ts (no YAML parser
// is a project dependency). The issue logic is covered in
// googleTagCheckIssue.test.ts; this covers the wiring and the separation from
// the deploy-gating e2e run.
const ROOT = process.cwd();
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");
const WORKFLOW = read(".github/workflows/google-tag-check.yml");
const FULL_SHA_PINNED_USES =
  /^\s*(?:-\s*)?uses:\s*\S+@[0-9a-f]{40}\s+# v\d+(?:\.\d+){0,2}\s*$/;
const LIVE_SPEC = "e2e-live/googleTag.live.ts";

function readJob(name: string) {
  const lines = WORKFLOW.split("\n");
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start === -1) {
    throw new Error(`no ${name} job`);
  }
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => /^ {2}\S+:\s*$/.test(line));
  return rest
    .slice(0, next === -1 ? rest.length : next)
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

describe("google-tag-check.yml", () => {
  it("runs on a schedule and on manual dispatch", () => {
    expect(WORKFLOW).toMatch(/^ {2}schedule:\s*$/m);
    expect(WORKFLOW).toMatch(/- cron: "[^"]+"/);
    expect(WORKFLOW).toMatch(/^ {2}workflow_dispatch:/m);
  });

  it("grants only contents: read at the workflow level", () => {
    const header = WORKFLOW.split(/^jobs:/m)[0];
    expect(header).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(header).not.toContain("issues: write");
  });

  it("pins every action to a full commit SHA with a version comment", () => {
    const usesLines = WORKFLOW.split("\n").filter((line) =>
      /^\s*(?:-\s*)?uses:/.test(line),
    );
    expect(usesLines.length).toBeGreaterThan(0);
    for (const line of usesLines) {
      expect(line).toMatch(FULL_SHA_PINNED_USES);
    }
  });

  it("builds, then runs the live check, in a job without issues: write", () => {
    const job = readJob("check");
    expect(job).toContain("npm run build");
    expect(job).toContain("npm run e2e:google-tag");
    expect(job).not.toContain("issues: write");
  });

  it("notifies only on scheduled failure, with issues: write", () => {
    const job = readJob("notify-google-tag-failure");
    expect(job).toContain("needs: check");
    expect(job).toContain("failure() && github.event_name == 'schedule'");
    expect(job).toContain("issues: write");
    expect(job).toContain("notifyGoogleTagCheckFailure");
  });

  it("closes only on scheduled success, with issues: write", () => {
    const job = readJob("close-resolved-google-tag-failure");
    expect(job).toContain("needs: check");
    expect(job).toContain("success() && github.event_name == 'schedule'");
    expect(job).toContain("issues: write");
    expect(job).toContain("closeResolvedGoogleTagCheckFailure");
  });
});

describe("the live Google Tag check is separate from the deploy-gating e2e", () => {
  it("has its own config, spec directory, and file suffix", () => {
    expect(existsSync(resolve(ROOT, LIVE_SPEC))).toBe(true);
    expect(liveConfig.testDir).toBe("./e2e-live");
    expect(liveConfig.testMatch).toBe("**/*.live.ts");
  });

  it("is not reachable from the main config's testDir and testMatch", () => {
    expect(mainConfig.testDir).toBe("./e2e");
    expect(mainConfig.testMatch).toBe("**/*.spec.ts");
    const liveFiles = readdirSync(resolve(ROOT, "e2e-live"), {
      recursive: true,
    }).map(String);
    const mainFiles = readdirSync(resolve(ROOT, "e2e"), {
      recursive: true,
    }).map(String);
    expect(liveFiles.length).toBeGreaterThan(0);
    expect(liveFiles.some((file) => file.endsWith(".spec.ts"))).toBe(false);
    expect(mainFiles.some((file) => file.endsWith(".live.ts"))).toBe(false);
  });

  it("is not run by npm run e2e, ci.yml, or the weekly production deploy", () => {
    const scripts = JSON.parse(read("package.json")).scripts;
    expect(scripts.e2e).toBe("playwright test");
    expect(scripts["e2e:google-tag"]).toContain("playwright.live.config.ts");
    for (const workflow of ["ci.yml", "weekly-production-deploy.yml"]) {
      const content = read(`.github/workflows/${workflow}`);
      expect(content).not.toContain("e2e:google-tag");
      expect(content).not.toContain("playwright.live.config.ts");
    }
  });
});
