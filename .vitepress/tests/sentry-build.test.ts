import { describe, it, expect, vi, afterEach } from "vitest";
import {
  UPLOAD_SKIPPED_MESSAGE,
  buildSentryVitePlugins,
  createUploadErrorHandler,
  shouldUploadSourceMaps,
  sourceMapModeFor,
} from "../sentry-build";

const UPLOAD_ENVIRONMENT = {
  SENTRY_AUTH_TOKEN: "sntrys_test",
  SENTRY_ORG: "example-org",
  SENTRY_PROJECT: "example-project",
};

type ApplyFunction = (
  _config: unknown,
  _configEnvironment: { command?: string; isSsrBuild?: boolean },
) => boolean;

describe("shouldUploadSourceMaps", () => {
  it("is on only when the token, org and project are all set", () => {
    expect(shouldUploadSourceMaps(UPLOAD_ENVIRONMENT)).toBe(true);
    expect(shouldUploadSourceMaps({})).toBe(false);
    expect(
      shouldUploadSourceMaps({ ...UPLOAD_ENVIRONMENT, SENTRY_AUTH_TOKEN: "" }),
    ).toBe(false);
    expect(
      shouldUploadSourceMaps({ ...UPLOAD_ENVIRONMENT, SENTRY_ORG: undefined }),
    ).toBe(false);
    expect(
      shouldUploadSourceMaps({ ...UPLOAD_ENVIRONMENT, SENTRY_PROJECT: "" }),
    ).toBe(false);
  });

  it("explains in one line which variables are needed", () => {
    expect(UPLOAD_SKIPPED_MESSAGE).not.toContain("\n");
    expect(UPLOAD_SKIPPED_MESSAGE).toContain("SENTRY_AUTH_TOKEN");
    expect(UPLOAD_SKIPPED_MESSAGE).toContain("SENTRY_ORG");
    expect(UPLOAD_SKIPPED_MESSAGE).toContain("SENTRY_PROJECT");
  });
});

describe("sourceMapModeFor", () => {
  it("generates hidden maps only when the upload is configured", () => {
    expect(sourceMapModeFor(UPLOAD_ENVIRONMENT)).toBe("hidden");
    expect(sourceMapModeFor({})).toBe(false);
  });
});

describe("buildSentryVitePlugins", () => {
  it("adds no plugins without the full set of variables", () => {
    expect(buildSentryVitePlugins({})).toEqual([]);
    expect(
      buildSentryVitePlugins({ SENTRY_AUTH_TOKEN: "sntrys_test" }),
    ).toEqual([]);
  });

  it("returns the upload plugins when fully configured", () => {
    const plugins = buildSentryVitePlugins(UPLOAD_ENVIRONMENT);
    expect(plugins.map((plugin) => plugin.name)).toContain(
      "sentry-vite-plugin",
    );
  });

  it("applies every plugin to the client build only, never VitePress's SSR build or the dev server", () => {
    const plugins = buildSentryVitePlugins(UPLOAD_ENVIRONMENT);
    expect(plugins.length).toBeGreaterThan(0);
    for (const plugin of plugins) {
      const apply = plugin.apply as ApplyFunction;
      expect(apply({}, { command: "build", isSsrBuild: false })).toBe(true);
      expect(apply({}, { command: "build", isSsrBuild: true })).toBe(false);
      expect(apply({}, { command: "serve", isSsrBuild: false })).toBe(false);
    }
  });
});

describe("createUploadErrorHandler", () => {
  it("rethrows the upload error so the build fails", () => {
    const handler = createUploadErrorHandler("not-a-real-token");
    expect(() => handler(new Error("Failed to create release"))).toThrow(
      "Sentry source map upload failed: Failed to create release",
    );
  });

  it("never lets the token reach the thrown message", () => {
    const handler = createUploadErrorHandler("not-a-real-token");
    const failure = new Error(
      "401 for Bearer not-a-real-token (not-a-real-token)",
    );
    expect(() => handler(failure)).toThrow(
      /Bearer \[redacted\] \(\[redacted\]\)/,
    );
    expect(() => handler(failure)).not.toThrow(/not-a-real-token/);
  });
});

describe("buildSentryVitePlugins error handling", () => {
  afterEach(() => {
    vi.doUnmock("@sentry/vite-plugin");
    vi.resetModules();
  });

  it("hands the plugin an errorHandler that rethrows", async () => {
    vi.resetModules();
    const sentryVitePlugin = vi.fn(() => []);
    vi.doMock("@sentry/vite-plugin", () => ({ sentryVitePlugin }));
    const { buildSentryVitePlugins: buildWithMock } =
      await import("../sentry-build");
    buildWithMock(UPLOAD_ENVIRONMENT);
    const [options] = sentryVitePlugin.mock.calls[0] as unknown as [
      { errorHandler: (error: Error) => void },
    ];
    expect(() => options.errorHandler(new Error("boom"))).toThrow(
      "Sentry source map upload failed: boom",
    );
  });
});
