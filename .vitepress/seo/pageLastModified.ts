import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// VitePress's own lastmod comes from the git date of the page's .md file, but
// both pages here are rendered by Vue components and data modules, so that date
// would not move when the visible content does. Each page instead lists the
// files that make up its content, a committed lastmod, and a hash of those
// files. The test in tests/seo/pageLastModified.test.ts fails when the hash no
// longer matches, which prompts whoever touches those files to set a new hash
// and, when the visible content changed, a new lastmod in the same commit (the
// test cannot check that the date was really bumped, so review should).
// Nothing here depends on git history or the build clock.
interface PageLastModified {
  // Path as VitePress lists it in the sitemap: "" for home, "privacy" otherwise.
  urlPath: string;
  lastmod: string;
  sources: string[];
  sourcesHash: string;
}

export const PAGE_LAST_MODIFIED: PageLastModified[] = [
  {
    urlPath: "",
    lastmod: "2026-12-24",
    sources: [
      "index.md",
      ".vitepress/theme/components/NeonPixelsPage.vue",
      ".vitepress/theme/components/ProjectSection.vue",
      ".vitepress/theme/components/ProjectSummary.vue",
      ".vitepress/theme/components/SiteNav.vue",
      ".vitepress/theme/components/ContactForm.vue",
      ".vitepress/theme/components/ExternalPolicyLink.vue",
      ".vitepress/theme/data/contact.ts",
      ".vitepress/theme/data/projects.ts",
      ".vitepress/theme/data/states.ts",
    ],
    sourcesHash:
      "8939380944e100f0e841397a6dd594c3077a8ad85aa5b9ba3c57aa1929c73fe0",
  },
  {
    urlPath: "privacy",
    lastmod: "2026-12-30",
    sources: [
      "privacy.md",
      ".vitepress/theme/components/PrivacyPolicy.vue",
      ".vitepress/theme/components/BulletList.vue",
      ".vitepress/theme/components/BulletListItem.vue",
      ".vitepress/theme/components/ExternalPolicyLink.vue",
      ".vitepress/theme/data/projects.ts",
      ".vitepress/theme/data/contact.ts",
      ".vitepress/theme/analytics/analyticsConsent.ts",
      ".vitepress/theme/analytics/loadGoogleAnalytics.ts",
    ],
    sourcesHash:
      "1a046be6242c39cf4c7bc3ce86c9b680bc914f08688fb52985d4b353eae07680",
  },
];

const LINE_ENDINGS = /\r\n/g;

export function hashSources(rootDir: string, sources: string[]) {
  const hash = createHash("sha256");
  for (const source of sources) {
    const content = readFileSync(resolve(rootDir, source), "utf8");
    hash.update(`${source}\n${content.replace(LINE_ENDINGS, "\n")}\n`);
  }
  return hash.digest("hex");
}

function stripSlashes(url: string) {
  return url.replace(/^\/+|\/+$/g, "");
}

export function addPageLastModified<Item extends { url: string }>(
  items: Item[],
  pages: PageLastModified[] = PAGE_LAST_MODIFIED,
) {
  return items.map((item) => {
    const page = pages.find(
      (candidate) => candidate.urlPath === stripSlashes(item.url),
    );
    return page ? { ...item, lastmod: page.lastmod } : item;
  });
}
