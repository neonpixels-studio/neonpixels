// @vitest-environment node
import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PAGE_LAST_MODIFIED,
  addPageLastModified,
  hashSources,
} from "../../seo/pageLastModified";

const PROJECT_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ONE_DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;

describe("PAGE_LAST_MODIFIED", () => {
  it.each(PAGE_LAST_MODIFIED)(
    "keeps $urlPath lastmod in step with its content files",
    (page) => {
      expect(page.lastmod).toMatch(ISO_DATE);
      expect(Date.parse(page.lastmod)).toBeLessThanOrEqual(
        Date.now() + ONE_DAY_IN_MILLISECONDS,
      );
      expect(
        hashSources(PROJECT_ROOT, page.sources),
        `Sources of ${page.urlPath || "/"} changed: update sourcesHash, and set lastmod to today if the visible content changed`,
      ).toBe(page.sourcesHash);
    },
  );
});

describe("addPageLastModified", () => {
  const pages = [
    {
      urlPath: "",
      lastmod: "2026-01-02",
      sources: [],
      sourcesHash: "",
    },
    {
      urlPath: "privacy.html",
      lastmod: "2026-03-04",
      sources: [],
      sourcesHash: "",
    },
  ];

  it.each([
    ["", "2026-01-02"],
    ["/", "2026-01-02"],
    ["privacy.html", "2026-03-04"],
    ["/privacy.html", "2026-03-04"],
  ])("sets lastmod for %j", (url, lastmod) => {
    expect(addPageLastModified([{ url }], pages)).toEqual([{ url, lastmod }]);
  });

  it("leaves unknown pages without a lastmod", () => {
    expect(addPageLastModified([{ url: "other" }], pages)).toEqual([
      { url: "other" },
    ]);
  });
});

describe("hashSources", () => {
  const SOURCE_FILE = "page.md";
  let rootDir = "";

  function hashContent(content: string) {
    writeFileSync(join(rootDir, SOURCE_FILE), content);
    return hashSources(rootDir, [SOURCE_FILE]);
  }

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), "neonpixels-hash-sources-"));
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("gives CRLF and LF checkouts the same hash", () => {
    expect(hashContent("one\r\ntwo\r\n")).toBe(hashContent("one\ntwo\n"));
  });

  it("changes the hash when the content changes", () => {
    expect(hashContent("one\n")).not.toBe(hashContent("two\n"));
  });
});
