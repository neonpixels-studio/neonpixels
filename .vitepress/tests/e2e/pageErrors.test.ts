import { describe, it, expect } from "vitest";
import { partitionResourceFailures } from "../../../e2e/support/pageErrors";

describe("partitionResourceFailures", () => {
  it("separates browser network-failure lines from everything else", () => {
    const result = partitionResourceFailures([
      "Failed to load resource: the server responded with a status of 404 (Not Found)",
      "Failed to load resource: the server responded with a status of 404 () http://x/y",
      "TypeError: boom",
    ]);
    expect(result.resourceFailures).toHaveLength(2);
    expect(result.otherErrors).toEqual(["TypeError: boom"]);
  });

  it("does not hide an error that merely mentions the phrase", () => {
    const message = "Hydration failed. Failed to load resource";
    expect(partitionResourceFailures([message]).otherErrors).toEqual([message]);
  });
});
