import { describe, it, expect, vi, afterEach } from "vitest";
import { NetlifyFormsStatusError } from "@theme/forms/NetlifyFormsStatusError";
import { reportSubmitFailure } from "@theme/forms/reportSubmitFailure";

// A stale chunk after a deploy, an offline visitor or a content blocker all
// make the on-demand SDK import reject.
vi.mock("@sentry/vue", () => {
  throw new Error("chunk failed");
});

describe("reportSubmitFailure when the Sentry SDK cannot load", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("resolves and logs a warning instead of rejecting", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      reportSubmitFailure(new NetlifyFormsStatusError(500)),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
  });
});
