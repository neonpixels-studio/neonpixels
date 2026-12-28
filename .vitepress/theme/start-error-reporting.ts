import type { App } from "vue";
import { SENTRY_DSN } from "../sentry-dsn";
import { queueEarlyErrors } from "./early-error-queue";

const IDLE_TIMEOUT_MS = 5000;
const FALLBACK_DELAY_MS = 1;

function whenPageLoaded(callback: () => void) {
  if (document.readyState === "complete") {
    callback();
    return;
  }
  window.addEventListener("load", callback, { once: true });
}

function whenIdle(callback: () => void) {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(callback, { timeout: IDLE_TIMEOUT_MS });
    return;
  }
  window.setTimeout(callback, FALLBACK_DELAY_MS);
}

// Failing to fetch or start the SDK (blocked chunk, ad blocker, bad init) must
// leave the page working, only unreported.
async function loadAndInit(
  app: App,
  environment: string,
  stopQueueing: ReturnType<typeof queueEarlyErrors>,
) {
  try {
    const { initErrorReporting, replayEarlyErrors } =
      await import("./error-reporting");
    // Stopped before init, so the SDK's own handlers never overlap the queue's.
    const earlyErrors = stopQueueing();
    initErrorReporting(app, {
      dsn: SENTRY_DSN,
      environment,
      origin: window.location.origin,
    });
    replayEarlyErrors(earlyErrors);
  } catch (error) {
    stopQueueing();
    console.error("Error reporting failed to start", error);
  }
}

// Starts Sentry after the page has loaded and the browser is idle, so the SDK
// chunk is never part of the entry bundle or the load path. Errors thrown in the
// meantime are queued and replayed once it has started.
export function startErrorReporting(app: App, environment: string) {
  const stopQueueing = queueEarlyErrors(app);
  whenPageLoaded(() => {
    whenIdle(() => {
      void loadAndInit(app, environment, stopQueueing);
    });
  });
}
