import { describe, it, expect, vi } from "vitest";

import {
  GOOGLE_TAG_CHECK_LABEL,
  ISSUE_MARKER,
  ISSUE_TITLE,
  closeResolvedGoogleTagCheckFailure,
  notifyGoogleTagCheckFailure,
} from "../../../.github/scripts/google-tag-check-issue.cjs";

// The open/comment/close lifecycle is covered in failureIssueTracker.test.ts;
// this covers what is specific to this check: its label, marker, and text.
const CONTEXT = {
  repo: { owner: "neonpixels-studio", repo: "neonpixels" },
  serverUrl: "https://github.com",
  runId: 7,
};
const RUN_URL =
  "https://github.com/neonpixels-studio/neonpixels/actions/runs/7";

function buildStubs(existingIssues: { number: number; body: string }[] = []) {
  const issues = {
    listForRepo: vi.fn().mockResolvedValue({ data: existingIssues }),
    create: vi.fn().mockResolvedValue({ data: { number: 99 } }),
    update: vi.fn().mockResolvedValue({}),
    createComment: vi.fn().mockResolvedValue({}),
  };
  const core = { info: vi.fn(), warning: vi.fn() };
  return { issues, core, github: { rest: { issues } } };
}

describe("notifyGoogleTagCheckFailure", () => {
  it("opens one labeled issue with the marker and the run link", async () => {
    const { github, core, issues } = buildStubs();
    await notifyGoogleTagCheckFailure({ github, context: CONTEXT, core });
    const params = issues.create.mock.calls[0][0];
    expect(params.title).toBe(ISSUE_TITLE);
    expect(params.labels).toEqual([GOOGLE_TAG_CHECK_LABEL]);
    expect(params.body).toContain(ISSUE_MARKER);
    expect(params.body).toContain(RUN_URL);
    expect(params.body).toContain("sitePolicy.ts");
  });

  it("does not open a duplicate while one is open", async () => {
    const { github, core, issues } = buildStubs([
      { number: 5, body: `${ISSUE_MARKER}\nbody` },
    ]);
    await notifyGoogleTagCheckFailure({ github, context: CONTEXT, core });
    expect(issues.create).not.toHaveBeenCalled();
  });
});

describe("closeResolvedGoogleTagCheckFailure", () => {
  it("closes the tracked issue", async () => {
    const { github, core, issues } = buildStubs([
      { number: 5, body: `${ISSUE_MARKER}\nbody` },
    ]);
    await closeResolvedGoogleTagCheckFailure({
      github,
      context: CONTEXT,
      core,
    });
    expect(issues.update).toHaveBeenCalledWith(
      expect.objectContaining({ issue_number: 5, state: "closed" }),
    );
  });
});
