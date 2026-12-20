// @vitest-environment node
import { describe, it, expect } from "vitest";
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
