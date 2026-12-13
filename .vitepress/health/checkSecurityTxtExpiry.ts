import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Scheduled renewal reminder for public/.well-known/security.txt. RFC 9116
// requires the file to carry an Expires date, and an expired file is treated
// as untrustworthy. This used to be a unit test, which meant that once the
// date got close every PR and the weekly production deploy (both run
// test:ci) went red with no code change behind it. Run by
// .github/workflows/security-txt-expiry.yml, which opens one reminder issue.
//
// Executed with plain `node` against this .ts file directly (native type
// stripping), like checkProjectUrls.ts, so it may only use Node built-ins.

const SECURITY_TXT_PATH = "public/.well-known/security.txt";
export const RENEWAL_WINDOW_DAYS = 30;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
const EXPIRES_FIELD = /^expires:\s*(.+)$/im;

export function readExpires(content: string): Date {
  const match = content.match(EXPIRES_FIELD);
  if (!match) {
    throw new Error("security.txt has no Expires field");
  }
  const expires = new Date(match[1].trim());
  if (Number.isNaN(expires.getTime())) {
    throw new Error(`security.txt Expires is not a valid date: ${match[1]}`);
  }
  return expires;
}

export function daysUntil(expires: Date, now: Date) {
  return (expires.getTime() - now.getTime()) / MILLISECONDS_PER_DAY;
}

export type ExpiryStatus = "ok" | "renew-soon" | "expired";

export function classifyExpiry(daysRemaining: number): ExpiryStatus {
  if (daysRemaining <= 0) {
    return "expired";
  }
  if (daysRemaining <= RENEWAL_WINDOW_DAYS) {
    return "renew-soon";
  }
  return "ok";
}

export function describeExpiry(expires: Date, now: Date) {
  const daysRemaining = daysUntil(expires, now);
  const status = classifyExpiry(daysRemaining);
  const expiresText = expires.toISOString();
  if (status === "expired") {
    return `FAIL security.txt expired on ${expiresText}. Renew it now.`;
  }
  const wholeDays = Math.floor(daysRemaining);
  if (status === "renew-soon") {
    return `FAIL security.txt expires on ${expiresText} (${wholeDays} days left, renewal window is ${RENEWAL_WINDOW_DAYS} days). Renew it.`;
  }
  return `OK   security.txt expires on ${expiresText} (${wholeDays} days left).`;
}

function writeStepSummary(summaryPath: string | undefined, line: string) {
  if (!summaryPath) {
    return;
  }
  appendFileSync(summaryPath, `- ${line}\n`);
}

export type RunOptions = {
  root: string;
  now: Date;
  summaryPath?: string;
};

// Returns the process exit code (1 inside the renewal window, expired, or
// unreadable) rather than exiting, so the gate is testable with a fixed clock.
export function run({ root, now, summaryPath }: RunOptions) {
  const content = readFileSync(resolve(root, SECURITY_TXT_PATH), "utf8");
  const expires = readExpires(content);
  const line = describeExpiry(expires, now);
  console.log(line);
  writeStepSummary(summaryPath, line);
  return classifyExpiry(daysUntil(expires, now)) === "ok" ? 0 : 1;
}

// Fail loud rather than silently skip the check on a Node without
// import.meta.main (<22.18 / <24.2): a silent exit 0 would close the issue.
if (import.meta.main === undefined) {
  throw new Error(
    "import.meta.main is unavailable on this Node version; need >=22.18 or >=24.2",
  );
}

// Unreadable file or Expires: still exit 1 and say so in the job summary.
export function runSafely(options: RunOptions) {
  try {
    return run(options);
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : String(error);
    writeStepSummary(
      options.summaryPath,
      `FAIL security.txt check broke: ${message}`,
    );
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = runSafely({
    root: process.cwd(),
    now: new Date(),
    summaryPath: process.env.GITHUB_STEP_SUMMARY,
  });
}
