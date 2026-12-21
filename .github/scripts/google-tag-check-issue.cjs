// Called from .github/workflows/google-tag-check.yml's notify and close jobs
// via actions/github-script. Configures the shared tracker
// (failure-issue-tracker.cjs) with its own label and marker so trackers never
// touch each other's issues; unit-tested against a stubbed `github` client.
// CommonJS (.cjs) because package.json sets "type": "module".
const { createFailureIssueTracker } = require("./failure-issue-tracker.cjs");

const ISSUE_TITLE = "Scheduled Google Tag check failed";
const GOOGLE_TAG_CHECK_LABEL = "google-tag-check";
const ISSUE_MARKER = "<!-- neonpixels:google-tag-check-notifier -->";

function buildIssueBody(runUrl) {
  return [
    "The scheduled Google Tag check failed. The real gtag.js, run against the " +
      "built site under its enforced Content-Security-Policy, either did not " +
      "load, raised a policy violation, or sent no measurement request. Most " +
      "often Google started using a host the policy does not allow; if so, " +
      "update `.vitepress/csp/sitePolicy.ts`. Google being down also fails it, " +
      "and a rerun then passes.",
    "",
    `Failed run (the log names the blocked URL and directive): ${runUrl}`,
    "",
    "This issue closes automatically when a later scheduled run passes. " +
      "Closing it manually early lets the next failure open a new one.",
  ].join("\n");
}

const tracker = createFailureIssueTracker({
  label: GOOGLE_TAG_CHECK_LABEL,
  marker: ISSUE_MARKER,
  title: ISSUE_TITLE,
  logName: "google-tag-check",
  buildIssueBody,
  recoveryMessage: "The real Google Tag runs under the enforced policy again.",
});

module.exports = {
  notifyGoogleTagCheckFailure: tracker.notify,
  closeResolvedGoogleTagCheckFailure: tracker.closeResolved,
  ISSUE_TITLE,
  GOOGLE_TAG_CHECK_LABEL,
  ISSUE_MARKER,
};
