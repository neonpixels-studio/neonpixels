import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";

import { describeError, sleep, writeStepSummary } from "./checkProjectUrls.ts";
import { describeContactFormFailure } from "./contactForm.ts";

// Scheduled smoke check of the deployed site: it shows that the rules in
// netlify.toml and the generated _headers file work on Netlify, which the e2e
// suite (a local server) cannot. Run by
// .github/workflows/project-url-check.yml with plain `node`, like
// checkProjectUrls.ts, so it may only use Node built-ins.

const SITE_ORIGIN = "https://neonpixels.dev";
const LEGACY_ORIGINS = ["https://neonpixels.io", "https://www.neonpixels.io"];
const PAGE_PATHS = ["/", "/privacy"];
const DASHBOARD_PATH = "/dashboard";
const DASHBOARD_ORIGIN = "https://dashboard.neonpixels.dev";
const UNKNOWN_PATH = "/live-site-check-unknown-path";
const SECURITY_TXT_PATH = "/.well-known/security.txt";
// Two segments, so a redirect that drops or truncates the path is caught.
const REDIRECT_PROBE_PATH = "/live-site-check/kept-path";
// HSTS with max-age=0 tells the browser to forget the rule, so it counts as lost.
const HSTS_ENABLED_PATTERN = /\bmax-age\s*=\s*"?0*[1-9]/i;
// "none" is shorthand for "noindex, nofollow", optionally after a crawler name.
// "max-image-preview:none" only limits previews, so it is allowed.
const NOINDEX_PATTERN =
  /\bnoindex\b|(?:^|,)\s*(?:(?!max-image-preview\s*:)[\w-]+\s*:\s*)?none\s*(?:,|$)/i;
const SAME_ORIGIN = "same-origin";
const CONTACT_LINE_PATTERN = /^contact:[ \t]*\S+/im;
const OK_STATUS = 200;
const NOT_FOUND_STATUS = 404;
const PERMANENT_REDIRECT_STATUS = 301;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 2_000;
export const FAILURES_OUTPUT_NAME = "failed_assertions";

export type LiveResponse = {
  status: number;
  headers: { get(_name: string): string | null };
  body: string;
};

export type FetchLike = (
  _url: string,
  _init: { redirect: "manual"; signal: AbortSignal },
) => Promise<
  Pick<LiveResponse, "status" | "headers"> & { text(): Promise<string> }
>;

// An evaluator returns what is wrong with a response, or null when it passes.
export type Evaluate = (_response: LiveResponse) => string | null;

export type Assertion = {
  name: string;
  url: string;
  evaluate: Evaluate;
};

export type AssertionResult = {
  name: string;
  url: string;
  failure: string | null;
};

type HeaderRule = {
  header: string;
  // Receives "" when the header is absent.
  passes: (_value: string) => boolean;
};

function equalsIgnoringCase(expected: string) {
  return (value: string) => value.toLowerCase() === expected;
}

const PAGE_HEADER_RULES: HeaderRule[] = [
  { header: "Content-Security-Policy", passes: (value) => value !== "" },
  {
    header: "Strict-Transport-Security",
    passes: (value) => HSTS_ENABLED_PATTERN.test(value),
  },
  { header: "X-Content-Type-Options", passes: equalsIgnoringCase("nosniff") },
  {
    header: "Cross-Origin-Opener-Policy",
    passes: equalsIgnoringCase(SAME_ORIGIN),
  },
  {
    header: "Cross-Origin-Resource-Policy",
    passes: equalsIgnoringCase(SAME_ORIGIN),
  },
  { header: "X-Robots-Tag", passes: (value) => !NOINDEX_PATTERN.test(value) },
];

function describeStatus(response: LiveResponse, expected: number) {
  if (response.status === expected) {
    return null;
  }
  return `expected HTTP ${expected}, got HTTP ${response.status}`;
}

function describeHeader(
  response: LiveResponse,
  { header, passes }: HeaderRule,
) {
  const value = response.headers.get(header)?.trim() ?? "";
  if (passes(value)) {
    return null;
  }
  if (!value) {
    return `no ${header} header`;
  }
  return `unexpected ${header} header: ${value}`;
}

export function evaluatePage(response: LiveResponse) {
  const statusFailure = describeStatus(response, OK_STATUS);
  if (statusFailure) {
    return statusFailure;
  }
  const headerFailures = PAGE_HEADER_RULES.map((rule) =>
    describeHeader(response, rule),
  ).filter(Boolean);
  return headerFailures.join("; ") || null;
}

export function evaluateContactForm(response: LiveResponse) {
  return (
    describeStatus(response, OK_STATUS) ??
    describeContactFormFailure(response.body)
  );
}

export function evaluateNotFound(response: LiveResponse) {
  return describeStatus(response, NOT_FOUND_STATUS);
}

export function evaluateSecurityTxt(response: LiveResponse) {
  const statusFailure = describeStatus(response, OK_STATUS);
  if (statusFailure) {
    return statusFailure;
  }
  if (!CONTACT_LINE_PATTERN.test(response.body)) {
    return "no Contact: line in the body";
  }
  return null;
}

export function evaluateRedirect(expectedLocation: string): Evaluate {
  return (response) => {
    const statusFailure = describeStatus(response, PERMANENT_REDIRECT_STATUS);
    if (statusFailure) {
      return statusFailure;
    }
    const location = response.headers.get("location");
    if (location !== expectedLocation) {
      return `expected Location ${expectedLocation}, got ${location ?? "none"}`;
    }
    return null;
  };
}

export function buildAssertions(): Assertion[] {
  const pages = PAGE_PATHS.map((path) => ({
    name: `${path} answers 200, is indexable and keeps its security headers`,
    url: `${SITE_ORIGIN}${path}`,
    evaluate: evaluatePage,
  }));
  const redirects = LEGACY_ORIGINS.map((origin) => ({
    name: `${new URL(origin).host} redirects with a 301 and keeps the path`,
    url: `${origin}${REDIRECT_PROBE_PATH}`,
    evaluate: evaluateRedirect(`${SITE_ORIGIN}${REDIRECT_PROBE_PATH}`),
  }));
  // Netlify adds the trailing slash to the bare origin in netlify.toml.
  const dashboardRedirects = [
    {
      name: `${DASHBOARD_PATH} redirects with a 301 to the dashboard app`,
      url: `${SITE_ORIGIN}${DASHBOARD_PATH}`,
      evaluate: evaluateRedirect(`${DASHBOARD_ORIGIN}/`),
    },
    {
      name: `${DASHBOARD_PATH}/* redirects with a 301 and keeps the path`,
      url: `${SITE_ORIGIN}${DASHBOARD_PATH}${REDIRECT_PROBE_PATH}`,
      evaluate: evaluateRedirect(`${DASHBOARD_ORIGIN}${REDIRECT_PROBE_PATH}`),
    },
  ];
  return [
    ...pages,
    {
      name: "/ serves a contact form that Netlify registered",
      url: `${SITE_ORIGIN}/`,
      evaluate: evaluateContactForm,
    },
    {
      name: "an unknown path answers 404",
      url: `${SITE_ORIGIN}${UNKNOWN_PATH}`,
      evaluate: evaluateNotFound,
    },
    {
      name: `${SECURITY_TXT_PATH} answers 200 with a Contact: line`,
      url: `${SITE_ORIGIN}${SECURITY_TXT_PATH}`,
      evaluate: evaluateSecurityTxt,
    },
    ...redirects,
    ...dashboardRedirects,
  ];
}

// Redirects are read, never followed. The timeout signal also covers the body.
async function request(url: string, fetchImpl: FetchLike) {
  const response = await fetchImpl(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const { status, headers } = response;
  return { status, headers, body: await response.text() };
}

async function attempt(assertion: Assertion, fetchImpl: FetchLike) {
  try {
    return assertion.evaluate(await request(assertion.url, fetchImpl));
  } catch (error) {
    return `request failed: ${describeError(error)}`;
  }
}

export async function checkAssertion(
  assertion: Assertion,
  fetchImpl: FetchLike,
  retryDelayMs = RETRY_DELAY_MS,
): Promise<AssertionResult> {
  let failure = await attempt(assertion, fetchImpl);
  for (let tries = 1; tries < MAX_ATTEMPTS && failure; tries++) {
    await sleep(retryDelayMs);
    failure = await attempt(assertion, fetchImpl);
  }
  return { name: assertion.name, url: assertion.url, failure };
}

export function formatResult({ name, url, failure }: AssertionResult) {
  if (!failure) {
    return `OK   ${name} (${url})`;
  }
  return `FAIL ${name} (${url}): ${failure}`;
}

// Step output read by the failure issue job. A random delimiter means no
// response header value can end the block early.
function writeFailuresOutput(outputPath: string | undefined, lines: string[]) {
  if (!outputPath || lines.length === 0) {
    return;
  }
  const delimiter = `EOF_${randomUUID()}`;
  appendFileSync(
    outputPath,
    `${FAILURES_OUTPUT_NAME}<<${delimiter}\n${lines.join("\n")}\n${delimiter}\n`,
  );
}

export type RunOptions = {
  fetchImpl: FetchLike;
  summaryPath?: string;
  outputPath?: string;
  retryDelayMs?: number;
};

// Returns the process exit code (1 when any assertion fails) rather than
// exiting, so the gate that decides whether the workflow fails is testable.
export async function run({
  fetchImpl,
  summaryPath,
  outputPath,
  retryDelayMs = RETRY_DELAY_MS,
}: RunOptions) {
  const results = await Promise.all(
    buildAssertions().map((assertion) =>
      checkAssertion(assertion, fetchImpl, retryDelayMs),
    ),
  );
  const lines = results.map(formatResult);
  console.log(lines.join("\n"));
  writeStepSummary(summaryPath, lines);

  const failures = results.filter((result) => result.failure);
  writeFailuresOutput(outputPath, failures.map(formatResult));
  if (failures.length === 0) {
    return 0;
  }
  console.error(
    `${failures.length} of ${results.length} live site assertions failed.`,
  );
  return 1;
}

// Importing checkProjectUrls.ts already throws on a Node without
// import.meta.main, so this cannot silently exit 0.
if (import.meta.main) {
  run({
    fetchImpl: fetch,
    summaryPath: process.env.GITHUB_STEP_SUMMARY,
    outputPath: process.env.GITHUB_OUTPUT,
  })
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
