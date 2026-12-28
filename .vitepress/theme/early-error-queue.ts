import type { App } from "vue";

// The first errors are the ones that explain a broken page, so later ones are
// dropped once the queue is full.
export const MAX_EARLY_ERRORS = 10;

export type EarlyError =
  | {
      kind: "window";
      message: string;
      filename: string;
      lineno: number;
      colno: number;
      error: unknown;
    }
  | { kind: "rejection"; reason: unknown }
  | { kind: "vue"; error: unknown; info: string };

type ErrorHandler = NonNullable<App["config"]["errorHandler"]>;

// Vue logs an unhandled component error to the console in production, and stops
// doing so once an errorHandler is set, so the queueing handler has to log it.
const logToConsole: ErrorHandler = (error) => console.error(error);

// Holds errors thrown before the Sentry SDK starts. Imports nothing from Sentry:
// this module is part of the entry bundle. The returned function stops listening
// and hands the queued errors over.
export function queueEarlyErrors(app: App) {
  const earlyErrors: EarlyError[] = [];
  const previousErrorHandler = app.config.errorHandler;

  function enqueue(earlyError: EarlyError) {
    if (earlyErrors.length >= MAX_EARLY_ERRORS) {
      return;
    }
    earlyErrors.push(earlyError);
  }

  function queueWindowError(event: ErrorEvent) {
    const { message, filename, lineno, colno, error } = event;
    enqueue({ kind: "window", message, filename, lineno, colno, error });
  }

  function queueRejection(event: PromiseRejectionEvent) {
    enqueue({ kind: "rejection", reason: event.reason });
  }

  const queueComponentError: ErrorHandler = (error, instance, info) => {
    enqueue({ kind: "vue", error, info });
    (previousErrorHandler ?? logToConsole)(error, instance, info);
  };

  window.addEventListener("error", queueWindowError);
  window.addEventListener("unhandledrejection", queueRejection);
  app.config.errorHandler = queueComponentError;

  return function stopQueueing() {
    window.removeEventListener("error", queueWindowError);
    window.removeEventListener("unhandledrejection", queueRejection);
    // Never replace a handler someone else (the SDK) has installed since.
    if (app.config.errorHandler === queueComponentError) {
      app.config.errorHandler = previousErrorHandler;
    }
    return earlyErrors.splice(0);
  };
}
