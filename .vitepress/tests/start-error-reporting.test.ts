import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { App } from "vue";

import { SENTRY_DSN } from "../sentry-dsn";

const initErrorReporting = vi.hoisted(() => vi.fn());
const replayEarlyErrors = vi.hoisted(() => vi.fn());

vi.mock("@theme/error-reporting", () => ({
  initErrorReporting,
  replayEarlyErrors,
}));

import { startErrorReporting } from "@theme/start-error-reporting";
import { rejectionOf } from "./helpers/sentryCapture";

const ENVIRONMENT = "preview";
let app: App;

function setReadyState(state: DocumentReadyState) {
  vi.spyOn(document, "readyState", "get").mockReturnValue(state);
}

async function flushDynamicImport() {
  await vi.dynamicImportSettled();
}

beforeEach(() => {
  app = { config: {} } as App;
  initErrorReporting.mockReset();
  replayEarlyErrors.mockReset();
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => callback());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("startErrorReporting", () => {
  it("does not load the SDK until the page has loaded", async () => {
    setReadyState("loading");
    startErrorReporting(app, ENVIRONMENT);
    await flushDynamicImport();
    expect(initErrorReporting).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("load"));
    await flushDynamicImport();
    expect(initErrorReporting).toHaveBeenCalledOnce();
  });

  it("starts with the app, the DSN, the build environment and the page origin", async () => {
    setReadyState("complete");
    startErrorReporting(app, ENVIRONMENT);
    await flushDynamicImport();
    expect(initErrorReporting).toHaveBeenCalledWith(app, {
      dsn: SENTRY_DSN,
      environment: ENVIRONMENT,
      origin: window.location.origin,
    });
  });

  it("waits for the browser to be idle", async () => {
    setReadyState("complete");
    let runIdle = () => {};
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
      runIdle = callback;
    });
    startErrorReporting(app, ENVIRONMENT);
    await flushDynamicImport();
    expect(initErrorReporting).not.toHaveBeenCalled();

    runIdle();
    await flushDynamicImport();
    expect(initErrorReporting).toHaveBeenCalledOnce();
  });

  it("falls back to a timeout where requestIdleCallback is missing", async () => {
    vi.useFakeTimers();
    setReadyState("complete");
    vi.stubGlobal("requestIdleCallback", undefined);
    startErrorReporting(app, ENVIRONMENT);
    expect(initErrorReporting).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();
    await flushDynamicImport();
    expect(initErrorReporting).toHaveBeenCalledOnce();
  });

  it("never throws when the SDK fails to start", async () => {
    setReadyState("complete");
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    initErrorReporting.mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => startErrorReporting(app, ENVIRONMENT)).not.toThrow();
    await flushDynamicImport();
    expect(consoleError).toHaveBeenCalledWith(
      "Error reporting failed to start",
      expect.any(Error),
    );
  });

  it("stops queueing before the SDK starts, then replays what was queued", async () => {
    setReadyState("loading");
    startErrorReporting(app, ENVIRONMENT);
    const queueingHandler = app.config.errorHandler;
    expect(queueingHandler).toBeDefined();
    window.dispatchEvent(rejectionOf("too early"));
    initErrorReporting.mockImplementation(() => {
      expect(app.config.errorHandler).toBeUndefined();
    });

    window.dispatchEvent(new Event("load"));
    await flushDynamicImport();
    expect(replayEarlyErrors).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        earlyError: { kind: "rejection", reason: "too early" },
      }),
    ]);
  });

  it("stops queueing when the SDK throws while starting", async () => {
    setReadyState("complete");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const removeListener = vi.spyOn(window, "removeEventListener");
    initErrorReporting.mockImplementation(() => {
      throw new Error("blocked");
    });
    startErrorReporting(app, ENVIRONMENT);
    await flushDynamicImport();

    expect(app.config.errorHandler).toBeUndefined();
    const removed = removeListener.mock.calls.map(([type]) => type);
    expect(removed).toContain("error");
    expect(removed).toContain("unhandledrejection");
    expect(replayEarlyErrors).not.toHaveBeenCalled();
  });

  it("keeps the SDK's Vue handler when the replay itself fails", async () => {
    setReadyState("complete");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sdkHandler = vi.fn();
    initErrorReporting.mockImplementation(() => {
      app.config.errorHandler = sdkHandler;
    });
    replayEarlyErrors.mockImplementation(() => {
      throw new Error("replay failed");
    });
    startErrorReporting(app, ENVIRONMENT);
    await flushDynamicImport();

    expect(app.config.errorHandler).toBe(sdkHandler);
  });

  it("stops queueing when the SDK chunk cannot be loaded", async () => {
    setReadyState("complete");
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    vi.resetModules();
    vi.doMock("@theme/error-reporting", () => {
      throw new Error("blocked chunk");
    });
    const fresh = await import("@theme/start-error-reporting");
    const removeListener = vi.spyOn(window, "removeEventListener");
    fresh.startErrorReporting(app, ENVIRONMENT);
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalled());

    expect(app.config.errorHandler).toBeUndefined();
    const removed = removeListener.mock.calls.map(([type]) => type);
    expect(removed).toContain("error");
    expect(removed).toContain("unhandledrejection");
    vi.doUnmock("@theme/error-reporting");
  });
});
