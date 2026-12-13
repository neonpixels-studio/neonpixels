import { afterAll, describe, expect, it, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  RENEWAL_WINDOW_DAYS,
  classifyExpiry,
  daysUntil,
  describeExpiry,
  readExpires,
  run,
  runSafely,
} from "../../health/checkSecurityTxtExpiry.ts";

const EXPIRES = new Date("2027-10-31T00:00:00.000Z");
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
const daysBefore = (days: number) =>
  new Date(EXPIRES.getTime() - days * MILLISECONDS_PER_DAY);

describe("readExpires", () => {
  it("reads the Expires field case-insensitively", () => {
    expect(
      readExpires(
        "Contact: mailto:a@b.test\nexpires: 2027-10-31T00:00:00.000Z\n",
      ),
    ).toEqual(EXPIRES);
  });

  it("throws when there is no Expires field", () => {
    expect(() => readExpires("Contact: mailto:a@b.test\n")).toThrow(
      /no Expires/,
    );
  });

  it("throws when Expires is not a date", () => {
    expect(() => readExpires("Expires: soon\n")).toThrow(/not a valid date/);
  });
});

describe("classifyExpiry with a fixed clock", () => {
  it("is ok well outside the renewal window", () => {
    expect(classifyExpiry(daysUntil(EXPIRES, daysBefore(200)))).toBe("ok");
  });

  it("is ok one day outside the window", () => {
    const now = daysBefore(RENEWAL_WINDOW_DAYS + 1);
    expect(classifyExpiry(daysUntil(EXPIRES, now))).toBe("ok");
  });

  it("asks for renewal exactly at the window edge", () => {
    const now = daysBefore(RENEWAL_WINDOW_DAYS);
    expect(classifyExpiry(daysUntil(EXPIRES, now))).toBe("renew-soon");
  });

  it("asks for renewal inside the window", () => {
    expect(classifyExpiry(daysUntil(EXPIRES, daysBefore(5)))).toBe(
      "renew-soon",
    );
  });

  it("reports expired at and after the Expires instant", () => {
    expect(classifyExpiry(daysUntil(EXPIRES, EXPIRES))).toBe("expired");
    expect(classifyExpiry(daysUntil(EXPIRES, daysBefore(-10)))).toBe("expired");
  });
});

describe("describeExpiry", () => {
  it("names the state in each case", () => {
    expect(describeExpiry(EXPIRES, daysBefore(100))).toMatch(/^OK/);
    expect(describeExpiry(EXPIRES, daysBefore(10))).toMatch(
      /^FAIL.*10 days left/,
    );
    expect(describeExpiry(EXPIRES, daysBefore(-1))).toMatch(/^FAIL.*expired/);
  });
});

describe("run (exit code gate)", () => {
  const root = mkdtempSync(join(tmpdir(), "security-txt-expiry-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "public/.well-known"), { recursive: true });
  writeFileSync(
    join(root, "public/.well-known/security.txt"),
    "Expires: 2027-10-31T00:00:00.000Z\n",
  );

  it("exits 0 outside the window", () => {
    expect(run({ root, now: daysBefore(100) })).toBe(0);
  });

  it("exits 1 inside the window and when expired", () => {
    expect(run({ root, now: daysBefore(10) })).toBe(1);
    expect(run({ root, now: daysBefore(-1) })).toBe(1);
  });

  it("writes the verdict to the step summary", () => {
    const summaryPath = join(root, "summary.md");
    run({ root, now: daysBefore(10), summaryPath });
    expect(readFileSync(summaryPath, "utf8")).toMatch(/^- FAIL/);
  });

  it("throws when the file is missing", () => {
    expect(() => run({ root: join(root, "nope"), now: EXPIRES })).toThrow();
  });

  it("runSafely turns a missing file into exit 1 with a summary line", () => {
    const summaryPath = join(root, "broken-summary.md");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const exitCode = runSafely({
      root: join(root, "nope"),
      now: EXPIRES,
      summaryPath,
    });
    errorSpy.mockRestore();
    expect(exitCode).toBe(1);
    expect(readFileSync(summaryPath, "utf8")).toMatch(/check broke/);
  });
});
