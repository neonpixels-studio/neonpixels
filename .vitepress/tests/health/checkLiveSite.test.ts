import { describe, it, expect, vi, afterAll } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  buildAssertions,
  checkAssertion,
  evaluateContactForm,
  evaluateNotFound,
  evaluatePage,
  evaluateRedirect,
  evaluateSecurityTxt,
  run,
  type Assertion,
  type FetchLike,
  type LiveResponse,
} from "../../health/checkLiveSite";

const NO_DELAY = 0;
const PAGE_HEADERS = {
  "content-security-policy": "default-src 'self'",
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};
const LOCATION = "https://neonpixels.dev/live-site-check/kept-path";
// As Netlify serves a form it registered: single quotes, no data-netlify.
const REGISTERED_FORM = `<form method='POST' name='contact'><input type="hidden" name="form-name" value="contact"></form>`;

function response(
  status: number,
  headers: Record<string, string> = {},
  body = "",
): LiveResponse {
  return { status, headers: new Headers(headers), body };
}

function fetched({ status, headers, body }: LiveResponse) {
  return { status, headers, text: async () => body };
}

function healthyResponse(url: string) {
  const { hostname, pathname } = new URL(url);
  if (hostname === "neonpixels.dev" && pathname.startsWith("/dashboard")) {
    const rest = pathname.slice("/dashboard".length) || "/";
    return response(301, {
      location: `https://dashboard.neonpixels.dev${rest}`,
    });
  }
  if (hostname !== "neonpixels.dev") {
    return response(301, { location: `https://neonpixels.dev${pathname}` });
  }
  if (pathname === "/.well-known/security.txt") {
    return response(200, {}, "Contact: mailto:info@neonpixels.dev\n");
  }
  if (pathname === "/") {
    return response(200, PAGE_HEADERS, REGISTERED_FORM);
  }
  if (pathname === "/privacy") {
    return response(200, PAGE_HEADERS);
  }
  return response(404);
}

const PAGE: Assertion = {
  name: "page",
  url: "https://example.test/",
  evaluate: evaluatePage,
};

describe("evaluatePage", () => {
  it("passes a 200 with a policy", () => {
    expect(evaluatePage(response(200, PAGE_HEADERS))).toBeNull();
  });

  it("fails on another status", () => {
    expect(evaluatePage(response(500, PAGE_HEADERS))).toBe(
      "expected HTTP 200, got HTTP 500",
    );
  });

  it.each([
    "content-security-policy",
    "strict-transport-security",
    "x-content-type-options",
    "cross-origin-opener-policy",
    "cross-origin-resource-policy",
  ])("fails and names a missing %s header", (header) => {
    const headers = new Headers(PAGE_HEADERS);
    headers.delete(header);
    const failure = evaluatePage({ status: 200, headers, body: "" });
    expect(failure?.toLowerCase()).toBe(`no ${header} header`);
  });

  it.each([
    ["Content-Security-Policy", " ", "no Content-Security-Policy header"],
    ["Strict-Transport-Security", "max-age=0", "unexpected"],
    ["Strict-Transport-Security", "includeSubDomains", "unexpected"],
    ["X-Content-Type-Options", "sniff", "unexpected"],
    ["Cross-Origin-Opener-Policy", "unsafe-none", "unexpected"],
    ["Cross-Origin-Resource-Policy", "cross-origin", "unexpected"],
    ["X-Robots-Tag", "noindex", "unexpected"],
    ["X-Robots-Tag", "googlebot: NOINDEX, nofollow", "unexpected"],
    ["X-Robots-Tag", "none", "unexpected"],
    ["X-Robots-Tag", "googlebot: none", "unexpected"],
    ["X-Robots-Tag", "max-image-preview:none, none", "unexpected"],
    ["X-Robots-Tag", "none, noarchive", "unexpected"],
    ["X-Robots-Tag", "noarchive, googlebot: none", "unexpected"],
  ])("fails and names %s: %s", (header, value, expected) => {
    const headers = new Headers(PAGE_HEADERS);
    headers.set(header, value);
    const failure = evaluatePage({ status: 200, headers, body: "" });
    expect(failure).toContain(expected);
    expect(failure).toContain(header);
  });

  it.each([
    "all",
    "max-image-preview:none",
    "googlebot: max-image-preview:none",
  ])("passes an indexable X-Robots-Tag: %s", (value) => {
    const headers = { ...PAGE_HEADERS, "x-robots-tag": value };
    expect(evaluatePage(response(200, headers))).toBeNull();
  });

  it("names every wrong header at once", () => {
    const failure = evaluatePage(response(200, { "x-robots-tag": "noindex" }));
    expect(failure).toContain("no Strict-Transport-Security header");
    expect(failure).toContain("unexpected X-Robots-Tag header: noindex");
  });

  it("does not accept a report-only policy", () => {
    const headers = new Headers(PAGE_HEADERS);
    headers.delete("content-security-policy");
    headers.set("content-security-policy-report-only", "default-src 'self'");
    expect(evaluatePage({ status: 200, headers, body: "" })).toBe(
      "no Content-Security-Policy header",
    );
  });
});

describe("evaluateContactForm", () => {
  it("passes a registered form", () => {
    expect(evaluateContactForm(response(200, {}, REGISTERED_FORM))).toBeNull();
  });

  it("fails on another status, even with the form in the body", () => {
    expect(evaluateContactForm(response(500, {}, REGISTERED_FORM))).toBe(
      "expected HTTP 200, got HTTP 500",
    );
  });

  it("fails on a page without the form", () => {
    expect(evaluateContactForm(response(200))).toBe("no form named contact");
  });
});

describe("evaluateNotFound", () => {
  it("passes a 404", () => {
    expect(evaluateNotFound(response(404))).toBeNull();
  });

  it("fails a soft 404", () => {
    expect(evaluateNotFound(response(200))).toBe(
      "expected HTTP 404, got HTTP 200",
    );
  });
});

describe("evaluateSecurityTxt", () => {
  it("passes a 200 with a Contact line", () => {
    const body = "# x\nContact: mailto:a@example.test\n";
    expect(evaluateSecurityTxt(response(200, {}, body))).toBeNull();
  });

  it("fails on another status", () => {
    expect(evaluateSecurityTxt(response(404))).toBe(
      "expected HTTP 200, got HTTP 404",
    );
  });

  it.each(["<!doctype html>", "Contact:\nExpires: 2030-01-01"])(
    "fails without a Contact value: %s",
    (body) => {
      expect(evaluateSecurityTxt(response(200, {}, body))).toBe(
        "no Contact: line in the body",
      );
    },
  );
});

describe("evaluateRedirect", () => {
  const evaluate = evaluateRedirect(LOCATION);

  it("passes a 301 to the same path", () => {
    expect(evaluate(response(301, { location: LOCATION }))).toBeNull();
  });

  it("fails a temporary redirect", () => {
    expect(evaluate(response(302, { location: LOCATION }))).toBe(
      "expected HTTP 301, got HTTP 302",
    );
  });

  it("fails when the path is dropped", () => {
    const dropped = response(301, { location: "https://neonpixels.dev/" });
    expect(evaluate(dropped)).toContain("got https://neonpixels.dev/");
  });

  it("fails without a Location header", () => {
    expect(evaluate(response(301))).toContain("got none");
  });
});

describe("buildAssertions", () => {
  it("covers both pages, the contact form, the 404, security.txt, both .io hosts and /dashboard", () => {
    expect(buildAssertions().map((assertion) => assertion.url)).toEqual([
      "https://neonpixels.dev/",
      "https://neonpixels.dev/privacy",
      "https://neonpixels.dev/",
      "https://neonpixels.dev/live-site-check-unknown-path",
      "https://neonpixels.dev/.well-known/security.txt",
      "https://neonpixels.io/live-site-check/kept-path",
      "https://www.neonpixels.io/live-site-check/kept-path",
      "https://neonpixels.dev/dashboard",
      "https://neonpixels.dev/dashboard/live-site-check/kept-path",
    ]);
  });
});

describe("checkAssertion", () => {
  it("reads redirects without following them, with a timeout", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      fetched(response(200, PAGE_HEADERS)),
    );
    await checkAssertion(PAGE, fetchImpl, NO_DELAY);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].redirect).toBe("manual");
    expect(fetchImpl.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("passes when one network failure is followed by a success", async () => {
    const fetchImpl = vi
      .fn<FetchLike>()
      .mockRejectedValueOnce(new Error("reset"))
      .mockResolvedValue(fetched(response(200, PAGE_HEADERS)));
    const result = await checkAssertion(PAGE, fetchImpl, NO_DELAY);
    expect(result.failure).toBeNull();
  });

  it("passes when one bad response is followed by a success", async () => {
    const fetchImpl = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(fetched(response(502)))
      .mockResolvedValue(fetched(response(200, PAGE_HEADERS)));
    const result = await checkAssertion(PAGE, fetchImpl, NO_DELAY);
    expect(result.failure).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("fails after exactly two network failures", async () => {
    const fetchImpl = vi
      .fn<FetchLike>()
      .mockRejectedValue(
        new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }),
      );
    const result = await checkAssertion(PAGE, fetchImpl, NO_DELAY);
    expect(result.failure).toBe("request failed: fetch failed (ENOTFOUND)");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("treats a body that cannot be read as a failed request", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => ({
      ...fetched(response(200, PAGE_HEADERS)),
      text: () => Promise.reject(new Error("aborted")),
    }));
    const result = await checkAssertion(PAGE, fetchImpl, NO_DELAY);
    expect(result.failure).toBe("request failed: aborted");
  });
});

describe("run (exit code gate)", () => {
  const directory = mkdtempSync(join(tmpdir(), "live-site-check-"));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  async function runWith(
    name: string,
    respond: (_url: string) => LiveResponse,
  ) {
    const summaryPath = join(directory, `${name}.md`);
    const outputPath = join(directory, `${name}.out`);
    const silence = vi.spyOn(console, "log").mockImplementation(() => {});
    const silenceError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const exitCode = await run({
      fetchImpl: async (url) => fetched(respond(url)),
      summaryPath,
      outputPath,
      retryDelayMs: NO_DELAY,
    });
    silence.mockRestore();
    silenceError.mockRestore();
    return { exitCode, summaryPath, outputPath };
  }

  it("returns 0 and writes no failure output when all pass", async () => {
    const { exitCode, outputPath } = await runWith("ok", healthyResponse);
    expect(exitCode).toBe(0);
    expect(() => readFileSync(outputPath, "utf8")).toThrow(/ENOENT/);
  });

  it("fails the run when Netlify did not process the form", async () => {
    const { exitCode, outputPath } = await runWith("unprocessed", (url) =>
      url === "https://neonpixels.dev/"
        ? response(
            200,
            PAGE_HEADERS,
            REGISTERED_FORM.replace("<form", '<form data-netlify="true"'),
          )
        : healthyResponse(url),
    );
    expect(exitCode).toBe(1);
    expect(readFileSync(outputPath, "utf8")).toContain(
      "a data-netlify attribute is still present",
    );
  });

  it("returns 1 and names each failed assertion", async () => {
    const { exitCode, summaryPath, outputPath } = await runWith(
      "down",
      (url) =>
        url.includes("neonpixels.io") ? response(200) : healthyResponse(url),
    );
    expect(exitCode).toBe(1);
    expect(readFileSync(summaryPath, "utf8")).toContain("FAIL neonpixels.io");
    const output = readFileSync(outputPath, "utf8");
    const [, delimiter] = /^failed_assertions<<(\S+)\n/.exec(output) ?? [];
    expect(output.endsWith(`\n${delimiter}\n`)).toBe(true);
    expect(output).toContain("FAIL neonpixels.io redirects");
    expect(output).toContain("FAIL www.neonpixels.io redirects");
    expect(output).not.toContain("OK ");
  });

  it.each([
    [
      "the /dashboard redirect is gone",
      "https://neonpixels.dev/dashboard",
      response(404),
      "FAIL /dashboard redirects",
    ],
    [
      "a deep /dashboard path is dropped",
      "https://neonpixels.dev/dashboard/live-site-check/kept-path",
      response(301, { location: "https://dashboard.neonpixels.dev/" }),
      "FAIL /dashboard/* redirects",
    ],
    [
      "production is noindexed",
      "https://neonpixels.dev/privacy",
      response(200, { ...PAGE_HEADERS, "x-robots-tag": "noindex" }),
      "unexpected X-Robots-Tag header: noindex",
    ],
  ])("fails the run when %s", async (name, brokenUrl, broken, expected) => {
    const { exitCode, outputPath } = await runWith(
      name.replace(/\W+/g, "-"),
      (url) => (url === brokenUrl ? broken : healthyResponse(url)),
    );
    expect(exitCode).toBe(1);
    expect(readFileSync(outputPath, "utf8")).toContain(expected);
  });
});
