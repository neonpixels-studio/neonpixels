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

describe("PAGE_LAST_MODIFIED", () => {
  it.each(PAGE_LAST_MODIFIED)(
    "keeps $urlPaths lastmod in step with its content files",
    (page) => {
      expect(page.lastmod).toMatch(ISO_DATE);
      expect(
        hashSources(PROJECT_ROOT, page.sources),
        `Content of ${page.urlPaths[0] || "/"} changed: set lastmod to today and sourcesHash to the new hash`,
      ).toBe(page.sourcesHash);
    },
  );
});

describe("addPageLastModified", () => {
  const pages = [
    {
      urlPaths: ["", "index.html"],
      lastmod: "2026-01-02",
      sources: [],
      sourcesHash: "",
    },
    {
      urlPaths: ["privacy", "privacy.html"],
      lastmod: "2026-03-04",
      sources: [],
      sourcesHash: "",
    },
  ];

  it.each([
    ["", "2026-01-02"],
    ["/", "2026-01-02"],
    ["privacy", "2026-03-04"],
    ["privacy.html", "2026-03-04"],
  ])("sets lastmod for %j", (url, lastmod) => {
    expect(addPageLastModified([{ url }], pages)).toEqual([{ url, lastmod }]);
  });

  it("leaves unknown pages without a lastmod", () => {
    expect(addPageLastModified([{ url: "other" }], pages)).toEqual([
      { url: "other" },
    ]);
  });
});
