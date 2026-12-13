// Called from .github/workflows/security-txt-expiry.yml's notify and close
// jobs via actions/github-script. Configures the shared tracker
// (failure-issue-tracker.cjs) with its own label and marker so trackers never
// touch each other's issues; unit-tested against a stubbed `github` client.
// CommonJS (.cjs) because package.json sets "type": "module".
const { createFailureIssueTracker } = require("./failure-issue-tracker.cjs");

const ISSUE_TITLE = "Renew security.txt before it expires";
const SECURITY_TXT_EXPIRY_LABEL = "security-txt-expiry";
const ISSUE_MARKER = "<!-- neonpixels:security-txt-expiry-notifier -->";

function buildIssueBody(runUrl) {
  return [
    "The scheduled security.txt check failed. Either " +
      "`public/.well-known/security.txt` is within 30 days of its `Expires` " +
      "date or already past it, or the check itself broke (see the run log). " +
      "If it is a renewal, move `Expires` forward (RFC 9116 recommends less " +
      "than a year ahead) and ship it.",
    "",
    `Failed run (the job summary shows the verdict): ${runUrl}`,
    "",
    "This issue closes automatically when a later scheduled run finds the " +
      "file outside the renewal window. Closing it manually early lets the " +
      "next scheduled run open a new one.",
  ].join("\n");
}

const tracker = createFailureIssueTracker({
  label: SECURITY_TXT_EXPIRY_LABEL,
  marker: ISSUE_MARKER,
  title: ISSUE_TITLE,
  logName: "security-txt-expiry",
  buildIssueBody,
  recoveryMessage: "security.txt is outside its renewal window again.",
});

module.exports = {
  notifySecurityTxtExpiry: tracker.notify,
  closeResolvedSecurityTxtExpiry: tracker.closeResolved,
  ISSUE_TITLE,
  SECURITY_TXT_EXPIRY_LABEL,
  ISSUE_MARKER,
};
