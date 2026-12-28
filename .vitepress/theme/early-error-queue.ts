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
  | { kind: "vue"; error: unknown; info: string; componentName?: string };

// Where and when the error happened: by the time it is replayed the visitor may
// be on another page.
export type QueuedError = {
  earlyError: EarlyError;
  pageUrl: string;
  // Seconds since the epoch, the unit Sentry uses.
  occurredAt: number;
};

const MILLISECONDS_PER_SECOND = 1000;

type ErrorHandler = NonNullable<App["config"]["errorHandler"]>;

// Vue logs an unhandled component error to the console in production, and stops
// doing so once an errorHandler is set, so the queueing handler has to log it.
const logToConsole: ErrorHandler = (error) => console.error(error);

function isPlainObject(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

// Errors and plain objects repeat when their contents do, anything else when it
// is the same value. Only V8 puts the message in the stack, so it is listed too.
function identityOf(thrown: unknown) {
  if (thrown instanceof Error) {
    return `${thrown.name}: ${thrown.message}\n${thrown.stack}`;
  }
  if (!isPlainObject(thrown)) {
    return thrown;
  }
  try {
    return JSON.stringify(thrown);
  } catch {
    return thrown;
  }
}

// What makes two early errors the same one, so a repeating error (which may be
// noise the SDK's filters drop) takes a single place in the queue.
function repeatKeyOf(earlyError: EarlyError) {
  if (earlyError.kind === "window") {
    const { message, filename, lineno, colno } = earlyError;
    return `${filename}:${lineno}:${colno} ${message}`;
  }
  if (earlyError.kind === "rejection") {
    return identityOf(earlyError.reason);
  }
  return identityOf(earlyError.error);
}

// A name only: holding the instance would keep its component tree in memory.
function componentNameOf(instance: Parameters<ErrorHandler>[1]) {
  const options = instance?.$options as
    { name?: string; __name?: string } | undefined;
  return options?.name ?? options?.__name;
}

// Holds errors thrown before the Sentry SDK starts. Imports nothing from Sentry:
// this module is part of the entry bundle. The returned function stops listening
// and hands the queued errors over.
export function queueEarlyErrors(app: App) {
  const queuedErrors: QueuedError[] = [];
  const seenErrors = new Set<unknown>();
  const previousErrorHandler = app.config.errorHandler;

  function enqueue(earlyError: EarlyError) {
    const repeatKey = repeatKeyOf(earlyError);
    if (queuedErrors.length >= MAX_EARLY_ERRORS || seenErrors.has(repeatKey)) {
      return;
    }
    seenErrors.add(repeatKey);
    queuedErrors.push({
      earlyError,
      pageUrl: window.location.href,
      occurredAt: Date.now() / MILLISECONDS_PER_SECOND,
    });
  }

  function queueWindowError(event: ErrorEvent) {
    const { message, filename, lineno, colno, error } = event;
    enqueue({ kind: "window", message, filename, lineno, colno, error });
  }

  function queueRejection(event: PromiseRejectionEvent) {
    enqueue({ kind: "rejection", reason: event.reason });
  }

  const queueComponentError: ErrorHandler = (error, instance, info) => {
    const componentName = componentNameOf(instance);
    enqueue({ kind: "vue", error, info, componentName });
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
    return queuedErrors.splice(0);
  };
}
