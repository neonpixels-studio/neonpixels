import type { Page } from "@playwright/test";

// Uncaught exceptions and console errors (Vue hydration mismatches log here
// in production builds) so a spec can assert the page ran clean.
export function trackPageErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  return errors;
}

// Chromium and WebKit log a console error for every failed network request
// ("Failed to load resource: the server responded with a status of 404 ...",
// WebKit appends the URL); Firefox logs none. The prefix is the shared part.
const RESOURCE_FAILURE_PREFIX = "Failed to load resource";

export function isBrowserResourceFailure(message: string) {
  return message.startsWith(RESOURCE_FAILURE_PREFIX);
}

// Splits out the engine-dependent network-failure lines so a spec can bound
// them and still assert that nothing else was logged.
export function partitionResourceFailures(errors: string[]) {
  return {
    resourceFailures: errors.filter(isBrowserResourceFailure),
    otherErrors: errors.filter((message) => !isBrowserResourceFailure(message)),
  };
}
