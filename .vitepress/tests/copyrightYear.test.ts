import { describe, it, expect } from "vitest";

import { resolveCopyrightYear } from "../copyrightYear";

describe("resolveCopyrightYear", () => {
  // Offsets put the local calendar year on the other side of the UTC one.
  it.each([
    ["2026-12-31T23:59:59Z", "2026"],
    ["2027-01-01T00:00:00Z", "2027"],
    ["2026-12-31T20:00:00-05:00", "2027"],
    ["2027-01-01T02:00:00+05:00", "2026"],
  ])("reads %s as the UTC year %s", (buildDate, expectedYear) => {
    expect(resolveCopyrightYear(new Date(buildDate))).toBe(expectedYear);
  });
});
