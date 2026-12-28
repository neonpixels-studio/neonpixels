import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { createSSRApp, h, type App, type Component } from "vue";
import { close, type BrowserOptions } from "@sentry/vue";

import { MAX_EARLY_ERRORS, queueEarlyErrors } from "@theme/early-error-queue";
import { initErrorReporting, replayEarlyErrors } from "@theme/error-reporting";
import {
  errorFrom,
  rejectionOf,
  sentExceptions,
  sentEnvelopes,
  stubTransport,
} from "./helpers/sentryCapture";

const DSN = "https://publicKey@o123.ingest.us.sentry.io/456";
const ORIGIN = "https://neonpixels.dev";
const SITE_SCRIPT = `${ORIGIN}/assets/app.js`;
const EXTENSION_SCRIPT = "chrome-extension://abc/content.js";
const THIRD_PARTY_SCRIPT = "https://cdn.example.com/widget.js";

function windowError(filename: string, message: string, error: unknown) {
  return new ErrorEvent("error", {
    message,
    filename,
    lineno: 1,
    colno: 1,
    error,
  });
}

function throwEarly(filename: string, message: string) {
  window.dispatchEvent(
    windowError(filename, message, errorFrom(filename, message)),
  );
}

// What start-error-reporting does once the SDK chunk has arrived.
function startSdk(app: App, stopQueueing: ReturnType<typeof queueEarlyErrors>) {
  const earlyErrors = stopQueueing();
  initErrorReporting(app, {
    dsn: DSN,
    environment: "preview",
    origin: ORIGIN,
    transport: stubTransport as BrowserOptions["transport"],
  });
  replayEarlyErrors(earlyErrors);
}

// A later error proves the earlier ones had their chance to be sent.
async function sentAfterSentinel() {
  window.dispatchEvent(rejectionOf(errorFrom(SITE_SCRIPT, "sentinel")));
  await vi.waitFor(() => expect(sentExceptions().join()).toContain("sentinel"));
  return sentExceptions().filter((sent) => !sent.includes("sentinel"));
}

// Hydrates server-rendered markup with a component that throws while doing so.
function hydrateBroken(app: App) {
  const container = document.createElement("div");
  container.innerHTML = "<p></p>";
  app.mount(container);
}

function brokenComponent(message: string): Component {
  return {
    name: "BrokenWidget",
    setup() {
      throw errorFrom(SITE_SCRIPT, message);
    },
    render: () => h("p"),
  };
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  sentEnvelopes.length = 0;
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await close();
  vi.restoreAllMocks();
});

describe("early error queue", () => {
  it("reports an error thrown before the SDK starts", async () => {
    const app = createSSRApp({});
    const stopQueueing = queueEarlyErrors(app);
    throwEarly(SITE_SCRIPT, "early throw");
    startSdk(app, stopQueueing);

    const sent = await sentAfterSentinel();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("early throw");
    expect(sent[0]).toContain("auto.browser.global_handlers.onerror");
  });

  it("reports an unhandled rejection from before the SDK starts", async () => {
    const app = createSSRApp({});
    const stopQueueing = queueEarlyErrors(app);
    window.dispatchEvent(
      rejectionOf(errorFrom(SITE_SCRIPT, "early rejection")),
    );
    startSdk(app, stopQueueing);

    const sent = await sentAfterSentinel();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("early rejection");
  });

  it("reports a component error thrown during hydration and still logs it", async () => {
    const app = createSSRApp(brokenComponent("hydration broke"));
    // Production Vue logs instead of rethrowing; the test build would rethrow
    // without an errorHandler, and the queue installs one.
    const stopQueueing = queueEarlyErrors(app);
    hydrateBroken(app);
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "hydration broke" }),
    );
    startSdk(app, stopQueueing);

    const sent = await sentAfterSentinel();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("hydration broke");
    expect(sent[0]).toContain("auto.function.vue.error_handler");
    const envelopes = JSON.stringify(sentEnvelopes);
    expect(envelopes).toContain('"componentName":"BrokenWidget"');
    expect(envelopes).toContain('"lifecycleHook":');
  });

  it("calls a Vue errorHandler that was already set, and puts it back", () => {
    const app = createSSRApp(brokenComponent("handled elsewhere"));
    const previousHandler = vi.fn();
    app.config.errorHandler = previousHandler;
    const stopQueueing = queueEarlyErrors(app);
    hydrateBroken(app);

    expect(previousHandler).toHaveBeenCalledOnce();
    expect(stopQueueing()).toHaveLength(1);
    expect(app.config.errorHandler).toBe(previousHandler);
  });

  it("keeps only the first MAX_EARLY_ERRORS errors", () => {
    const stopQueueing = queueEarlyErrors(createSSRApp({}));
    const reasons = Array.from(
      { length: MAX_EARLY_ERRORS + 3 },
      (_, index) => `rejection ${index}`,
    );
    reasons.forEach((reason) => window.dispatchEvent(rejectionOf(reason)));

    expect(stopQueueing()).toEqual(
      reasons.slice(0, MAX_EARLY_ERRORS).map((reason) =>
        expect.objectContaining({
          earlyError: { kind: "rejection", reason },
        }),
      ),
    );
  });

  it("reports the page and time the error happened, not the replay's", async () => {
    const app = createSSRApp({});
    const stopQueueing = queueEarlyErrors(app);
    const occurredAt = 1_700_000_000;
    window.history.pushState({}, "", "/first-page?token=secret");
    const clock = vi.spyOn(Date, "now").mockReturnValue(occurredAt * 1000);
    throwEarly(SITE_SCRIPT, "thrown on the first page");
    clock.mockRestore();
    window.history.pushState({}, "", "/second-page");
    startSdk(app, stopQueueing);

    await sentAfterSentinel();
    const replayed = sentEnvelopes
      .map((envelope) => JSON.stringify(envelope))
      .find((envelope) => envelope.includes("thrown on the first page"));
    expect(replayed).toContain(`"timestamp":${occurredAt}`);
    expect(replayed).toContain("/first-page?token=");
    expect(replayed).not.toContain("secret");
  });

  it("drops early errors the SDK's filters reject, with or without a stack", async () => {
    const app = createSSRApp({});
    const stopQueueing = queueEarlyErrors(app);
    throwEarly(EXTENSION_SCRIPT, "from an extension");
    throwEarly(SITE_SCRIPT, "ResizeObserver loop limit exceeded");
    window.dispatchEvent(
      windowError(THIRD_PARTY_SCRIPT, "thrown string", "thrown string"),
    );
    startSdk(app, stopQueueing);

    expect(await sentAfterSentinel()).toEqual([]);
  });

  it("queues a repeating error once, so it cannot push out a later one", async () => {
    const app = createSSRApp({});
    const stopQueueing = queueEarlyErrors(app);
    const notice = "ResizeObserver loop limit exceeded";
    const repeated = errorFrom(EXTENSION_SCRIPT, "extension loop");
    Array.from({ length: MAX_EARLY_ERRORS }).forEach(() => {
      window.dispatchEvent(windowError(SITE_SCRIPT, notice, null));
      window.dispatchEvent(rejectionOf(repeated));
    });
    throwEarly(SITE_SCRIPT, "the real failure");
    startSdk(app, stopQueueing);

    const sent = await sentAfterSentinel();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("the real failure");
  });

  it.each([
    ["the same message-free stack", "helper@https://neonpixels.dev/a.js:1:1"],
    ["no stack", undefined],
  ])("keeps errors with different messages and %s apart", (_, stack) => {
    const stopQueueing = queueEarlyErrors(createSSRApp({}));
    ["first", "second"].forEach((message) => {
      const error = new Error(message);
      error.stack = stack;
      window.dispatchEvent(rejectionOf(error));
    });

    expect(stopQueueing()).toHaveLength(2);
  });

  it("queues equal plain-object reasons once, and keeps unserializable ones", () => {
    const stopQueueing = queueEarlyErrors(createSSRApp({}));
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    [{ code: 1 }, { code: 1 }, { code: 2 }, circular].forEach((reason) =>
      window.dispatchEvent(rejectionOf(reason)),
    );

    expect(stopQueueing()).toHaveLength(3);
  });

  it("removes its listeners once stopped, so nothing is reported twice", async () => {
    const app = createSSRApp({});
    const stopQueueing = queueEarlyErrors(app);
    window.dispatchEvent(rejectionOf(errorFrom(SITE_SCRIPT, "only once")));
    startSdk(app, stopQueueing);
    window.dispatchEvent(rejectionOf(errorFrom(SITE_SCRIPT, "after start")));

    const sent = await sentAfterSentinel();
    expect(sent.filter((event) => event.includes("only once"))).toHaveLength(1);
    expect(sent.filter((event) => event.includes("after start"))).toHaveLength(
      1,
    );
    expect(stopQueueing()).toEqual([]);
  });
});
