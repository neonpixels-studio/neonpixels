import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type AllowlistEntry = {
  id: string;
  package: string;
  reason: string;
  expires: string;
};

const ROOT = process.cwd();
const ADVISORY_ID = /^GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const allowlist: AllowlistEntry[] = JSON.parse(
  readFileSync(resolve(ROOT, "audit-allowlist.json"), "utf8"),
);
const lockfile: { packages: Record<string, { dev?: boolean }> } = JSON.parse(
  readFileSync(resolve(ROOT, "package-lock.json"), "utf8"),
);

describe("audit-allowlist.json", () => {
  it("has entries in the shape the shared audit gate reads", () => {
    expect(allowlist.length).toBeGreaterThan(0);
    for (const entry of allowlist) {
      expect(Object.keys(entry).sort()).toEqual([
        "expires",
        "id",
        "package",
        "reason",
      ]);
      expect(entry.id).toMatch(ADVISORY_ID);
      expect(entry.package.length).toBeGreaterThan(0);
      expect(entry.reason.length).toBeGreaterThan(0);
      expect(entry.expires).toMatch(ISO_DATE);
      expect(Number.isNaN(Date.parse(entry.expires))).toBe(false);
    }
  });

  // The shared format is per advisory id and package, not per install path,
  // so this keeps the "build tooling only" justification honest: every
  // installed copy of an allowlisted package must be a dev dependency.
  it("allowlists only packages whose every installed copy is a dev dependency", () => {
    for (const entry of allowlist) {
      const copies = Object.entries(lockfile.packages).filter(([path]) =>
        path.endsWith(`node_modules/${entry.package}`),
      );
      expect(copies.length, entry.package).toBeGreaterThan(0);
      for (const [path, details] of copies) {
        expect(details.dev, path).toBe(true);
      }
    }
  });
});
