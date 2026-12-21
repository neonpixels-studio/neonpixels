import { expect, test, type Page, type Request } from "@playwright/test";
import { trackCspViolations } from "../e2e/support/cspViolations.ts";
import { trackPageErrors } from "../e2e/support/pageErrors.ts";
import { GA_MEASUREMENT_ID } from "../.vitepress/theme/analytics/loadGoogleAnalytics.ts";

const GTAG_LOADER_PREFIX = "https://www.googletagmanager.com/gtag/js";
const COLLECT_PATH_FRAGMENT = "/collect";
const GOOGLE_HOST_PATTERN =
  /(^|\.)(google-analytics\.com|doubleclick\.net|analytics\.google\.com|googletagmanager\.com|google\.com)$/;
const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const MEASUREMENT_TIMEOUT_MS = 20_000;
const SETTLE_TIMEOUT_MS = 10_000;
// Three sequential polls plus navigation must fit, so a slow Google reports its
// own message instead of Playwright's generic test timeout.
const TEST_TIMEOUT_MS = 100_000;

function isMeasurementRequest(url: URL) {
  return (
    GOOGLE_HOST_PATTERN.test(url.hostname) &&
    url.pathname.includes(COLLECT_PATH_FRAGMENT)
  );
}

// Answers every measurement beacon locally, so nothing reaches the real GA4
// property. The policy still decides first: a beacon it blocks never gets here,
// so it is neither answered nor counted.
async function interceptMeasurementRequests(page: Page) {
  const requests: string[] = [];
  await page.route(
    (url) => isMeasurementRequest(url),
    async (route) => {
      requests.push(route.request().url());
      await route.fulfill({ status: HTTP_NO_CONTENT });
    },
  );
  return requests;
}

// The real loader is not intercepted. Recording its response is what lets the
// test fail clearly when it never loaded.
function trackLoaderResponses(page: Page) {
  const statuses: number[] = [];
  page.on("response", (response) => {
    if (response.url().startsWith(GTAG_LOADER_PREFIX)) {
      statuses.push(response.status());
    }
  });
  return statuses;
}

function trackFailedLoaderRequests(page: Page) {
  const failures: string[] = [];
  page.on("requestfailed", (request: Request) => {
    if (request.url().startsWith(GTAG_LOADER_PREFIX)) {
      failures.push(
        `${request.url()} ${request.failure()?.errorText ?? "unknown error"}`,
      );
    }
  });
  return failures;
}

function hasGoogleTagRuntime(page: Page) {
  return page.evaluate(
    (measurementId) =>
      Boolean(
        (window as unknown as { google_tag_manager?: Record<string, unknown> })
          .google_tag_manager?.[measurementId],
      ),
    GA_MEASUREMENT_ID,
  );
}

function describeObservations(observations: {
  loaderStatuses: number[];
  pageErrors: string[];
  loaderFailures: string[];
  cspViolations: string[];
  measurementRequests: string[];
}) {
  return [
    `loader statuses: ${observations.loaderStatuses.join(", ") || "none"}`,
    `loader failures: ${observations.loaderFailures.join(", ") || "none"}`,
    `CSP violations: ${observations.cspViolations.join(" | ") || "none"}`,
    `page errors: ${observations.pageErrors.join(" | ") || "none"}`,
    `measurement requests answered: ${observations.measurementRequests.length}`,
  ].join("\n");
}

// A poll's own message is fixed when the poll starts, before anything has been
// observed; this adds what was seen by the time it gave up.
async function withObservations(
  check: () => Promise<void>,
  summarize: () => string,
) {
  try {
    await check();
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${summarize()}`, {
      cause: error,
    });
  }
}

test("the real Google Tag runs under the enforced CSP", async ({ page }) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  const cspViolations = await trackCspViolations(page);
  const pageErrors = trackPageErrors(page);
  const loaderStatuses = trackLoaderResponses(page);
  const loaderFailures = trackFailedLoaderRequests(page);
  const measurementRequests = await interceptMeasurementRequests(page);
  const summarize = () =>
    describeObservations({
      loaderStatuses,
      pageErrors,
      loaderFailures,
      cspViolations,
      measurementRequests,
    });

  await page.goto("/");
  await page
    .getByRole("region", { name: "Analytics consent" })
    .getByRole("button", { name: "Accept" })
    .click();

  await withObservations(async () => {
    await expect
      .poll(() => loaderStatuses, {
        message: "gtag.js never answered",
        timeout: MEASUREMENT_TIMEOUT_MS,
      })
      .toContain(HTTP_OK);
    await expect
      .poll(() => hasGoogleTagRuntime(page), {
        message: "gtag.js loaded but did not start for the measurement id",
        timeout: MEASUREMENT_TIMEOUT_MS,
      })
      .toBe(true);
    await expect
      .poll(() => measurementRequests.length, {
        message: "no measurement request reached the network layer",
        timeout: MEASUREMENT_TIMEOUT_MS,
      })
      .toBeGreaterThan(0);
  }, summarize);
  await page.waitForLoadState("networkidle", { timeout: SETTLE_TIMEOUT_MS });

  expect(cspViolations).toEqual([]);
  expect(pageErrors).toEqual([]);
});
