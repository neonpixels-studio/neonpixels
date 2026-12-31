import { defineConfig, type Plugin } from "vitepress";
import tailwindcss from "@tailwindcss/vite";
import { resolveSentryEnvironment } from "@neon-pixels/sentry";

import { resolveCopyrightYear } from "./copyrightYear";
import { writeSiteHeaders } from "./csp/writeSiteHeaders";
import { writeFontPreloadLink } from "./fonts/writeFontPreloadLink";
import { getNoindexHeaderLines } from "./robots/getNoindexHeaderLines";
import { buildNotFoundHead, buildPageSeoHead } from "./seo/buildPageSeoHead";
import { addPageLastModified } from "./seo/pageLastModified";
import { assertBuildOutputHasNoSourceMaps } from "./scan-source-maps";
import {
  UPLOAD_SKIPPED_MESSAGE,
  buildSentryVitePlugins,
  shouldUploadSourceMaps,
  sourceMapModeFor,
} from "./sentry-build";
import { PROJECTS, type Project } from "./theme/data/projects";
import { buildGeneratedCss } from "./theme/generatedStyles";

const SITE_URL = "https://neonpixels.dev";
// Netlify's CONTEXT exists only at build time, so the Sentry environment is
// resolved here and baked into the bundle (see vite.define below).
const SENTRY_ENVIRONMENT = resolveSentryEnvironment({
  netlifyContext: process.env.CONTEXT,
});
const UPLOAD_SOURCE_MAPS = shouldUploadSourceMaps(process.env);
// Computed once so the server-rendered and client bundles carry the same year.
const COPYRIGHT_YEAR = resolveCopyrightYear(new Date());

const DESCRIPTION =
  "A very small studio and one very caffeinated agent, shipping the tools we kept wishing existed. Grimicorn, FarFlung, Basin and Markpost — every project started as a personal annoyance and escaped into production.";
const OG_IMAGE = `${SITE_URL}/images/social-card.png`;
const OG_IMAGE_ALT =
  "Neon Pixels wordmark on a dark grid, with the pixel logo mark and the four project names — grimicorn.dev, farflung.io, basin.fm, markpost.io — glowing in lime, cyan, amber and pink.";

// The org exists to promote the four projects, but PROJECTS already owns their
// canonical name/url/description — deriving each project's ld+json node from
// it means the project graph can't drift from what's rendered on the page
// (issue #83).
//
// Each project is its own WebSite node, linked back to the org via
// `publisher`, rather than folded into the Organization node as `sameAs` or
// `hasPart`: schema.org defines `sameAs` as an identity assertion ("this page
// and that page describe the same thing"), so listing the four project
// domains there would tell crawlers neonpixels.dev *is* grimicorn.dev,
// farflung.io, basin.fm and markpost.io — the opposite of "the org publishes
// these products". `hasPart` isn't defined on Organization at all (only on
// CreativeWork/Place), so it validates as an unrecognized property there. A
// `@graph` of sibling nodes tied together by `publisher` is the shape that
// both validates and expresses the intended org -> product relationship.
//
// WebSite over SoftwareApplication deliberately: SoftwareApplication is a
// rich-result type Google grades on `offers`/`aggregateRating` (neither of
// which exists for these projects, three of which are still `"IN PROGRESS"`
// per PROJECTS), so claiming it would trade "not present" for "invalid" in
// Search Console. WebSite carries no such required-field contract.
const ORGANIZATION_ID = `${SITE_URL}#organization`;

// Only the fields the ld+json node actually reads — narrower than the full
// Project type so a test fixture doesn't have to fabricate every pill color
// and animation timing just to exercise this function.
type ProjectJsonLdSource = Pick<
  Project,
  "name" | "tld" | "url" | "description"
>;

function projectLabel(project: ProjectJsonLdSource) {
  return `${project.name}${project.tld}`;
}

function buildProjectNode(project: ProjectJsonLdSource) {
  return {
    "@type": "WebSite",
    "@id": `${project.url}#website`,
    name: projectLabel(project),
    url: project.url,
    description: project.description,
    publisher: { "@id": ORGANIZATION_ID },
  };
}

// Exported (rather than inlined below) so a test can feed it a fixture
// description containing "</script>" and assert on the serialized string —
// asserting only on the parsed object would hide a regression that stops
// escaping "<", since JSON.parse silently undoes the escape either way.
//
// `<` isn't escaped by JSON.stringify, and this payload interpolates project
// descriptions from a data module edited independently of this file — a
// description containing "</script>" would otherwise close the tag early.
// "<" is valid JSON and parses back to "<", so nothing downstream changes.
export function buildOrganizationJsonLd(projects: ProjectJsonLdSource[]) {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": ORGANIZATION_ID,
        name: "Neon Pixels",
        description: DESCRIPTION,
        url: SITE_URL,
        logo: `${SITE_URL}/images/neon-pixels-mark.svg`,
        image: OG_IMAGE,
      },
      ...projects.map(buildProjectNode),
    ],
  }).replace(/</g, "\\u003c");
}

const JSON_LD = buildOrganizationJsonLd(PROJECTS);
const GENERATED_CSS = buildGeneratedCss();

export default defineConfig({
  title: "Neon Pixels",
  description: DESCRIPTION,
  lang: "en-US",
  // One address per page: links, canonical, og:url and the sitemap drop .html.
  // netlify.toml rewrites /privacy to the built privacy.html file.
  cleanUrls: true,
  // The site is dark-only (see the color-scheme meta tag and style.css), so there
  // is no light/dark switch. With the default `appearance: true`, VitePress's
  // useData() builds a color-mode ref that injects a runtime <style> element (a
  // transition reset) on every start, which the enforced Content-Security-Policy
  // blocks: no hash can cover it because it is created after the page is hashed.
  appearance: false,
  // Repo docs, scratch files, the original design export and Playwright output
  // are not site routes.
  srcExclude: [
    "README.md",
    "_claude-*.md",
    "_scratch.md",
    "export/**",
    "test-results/**",
    "playwright-report/**",
  ],
  sitemap: {
    hostname: SITE_URL,
    transformItems: (items) => addPageLastModified(items),
  },
  head: [
    // Google Analytics is intentionally not declared here — it's injected at
    // runtime, gated behind DNT/GPC and a consent banner, by
    // .vitepress/theme/components/ConsentBanner.vue (see
    // .vitepress/theme/analytics/ and csp-head-crosscheck.test.ts).
    //
    // Fonts are self-hosted — see .vitepress/theme/index.ts
    // Canonical, og:url, og:title, twitter:title, og:description and
    // twitter:description are per-page: see
    // transformHead below.
    // Theme color
    ["meta", { name: "theme-color", content: "#08080a" }],
    // Dark-only site: native controls, scrollbars and autofill render dark
    ["meta", { name: "color-scheme", content: "dark" }],
    // Open Graph
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:locale", content: "en_US" }],
    ["meta", { property: "og:image", content: OG_IMAGE }],
    ["meta", { property: "og:image:width", content: "1200" }],
    ["meta", { property: "og:image:height", content: "630" }],
    ["meta", { property: "og:image:alt", content: OG_IMAGE_ALT }],
    // Twitter Card
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
    ["meta", { name: "twitter:image", content: OG_IMAGE }],
    ["meta", { name: "twitter:image:alt", content: OG_IMAGE_ALT }],
    // Structured data
    ["script", { type: "application/ld+json" }, JSON_LD],
    // Per-value classes generated from the theme data (accents, glows, gradients).
    // They live here, as one hashed <style> element, because a style attribute
    // would need 'unsafe-inline' — see .vitepress/theme/generatedStyles.ts.
    ["style", {}, GENERATED_CSS],
    // Favicon
    [
      "link",
      {
        rel: "icon",
        type: "image/png",
        href: "/images/favicon-96x96.png?v=20260808",
        sizes: "96x96",
      },
    ],
    [
      "link",
      {
        rel: "icon",
        type: "image/svg+xml",
        href: "/images/favicon.svg?v=20260808",
      },
    ],
    ["link", { rel: "shortcut icon", href: "/images/favicon.ico?v=20260808" }],
    [
      "link",
      {
        rel: "apple-touch-icon",
        sizes: "180x180",
        href: "/images/apple-touch-icon.png?v=20260808",
      },
    ],
    ["meta", { name: "apple-mobile-web-app-title", content: "Neon Pixels" }],
    ["link", { rel: "manifest", href: "/images/site.webmanifest?v=20260808" }],
  ],
  transformHead({ pageData, siteConfig }) {
    if (pageData.isNotFound) {
      return buildNotFoundHead();
    }
    return buildPageSeoHead({
      siteUrl: SITE_URL,
      relativePath: pageData.relativePath,
      cleanUrls: siteConfig.cleanUrls ?? false,
      title: pageData.title || siteConfig.site.title,
      description: pageData.description,
      fallbackDescription: DESCRIPTION,
    });
  },
  vite: {
    // tailwindcss() is typed against the top-level Vite 8 (required by Vitest),
    // while VitePress bundles its own Vite 6 (pinned via the `overrides` block
    // in package.json to pull in a patched vite/esbuild). The Plugin shapes are
    // compatible at runtime but nominally distinct across the major gap, so
    // cast to VitePress's re-exported (Vite 6) Plugin type at the seam.
    plugins: [
      tailwindcss() as unknown as Plugin[],
      ...(buildSentryVitePlugins(process.env) as unknown as Plugin[]),
    ],
    define: {
      "import.meta.env.VITE_SENTRY_ENVIRONMENT":
        JSON.stringify(SENTRY_ENVIRONMENT),
      "import.meta.env.VITE_COPYRIGHT_YEAR": JSON.stringify(COPYRIGHT_YEAR),
      // Strips the SDK's debug-only logging (it warns that the app is already
      // mounted, which is always true here) and shrinks the chunk.
      __SENTRY_DEBUG__: "false",
    },
    build: {
      sourcemap: sourceMapModeFor(process.env),
    },
  },
  // Preloads the self-hosted Archivo 900 face (the hero/404 wordmark, plus every
  // other .font-display heading) so it doesn't visibly swap in after CSS parse.
  // The href is read back from the real build output, never hand-hardcoded to a
  // hashed filename — see ./fonts/writeFontPreloadLink. Runs first so the CSP
  // step below always hashes the final, fully-mutated HTML — today the preload
  // <link> carries no inline script for it to hash, but ordering it any other
  // way would make that an accident rather than a guarantee.
  //
  // Then hashes the inline scripts and styles in the built pages and writes the
  // enforced Content-Security-Policy and the other security headers to the
  // publish dir's `_headers` (see ./csp). Derived from the real build output so
  // the hashes can never drift silently, and the build fails on markup no hash
  // can cover, such as a style attribute. Violations are reported to Sentry.
  //
  // Also noindexes deploy-preview/branch-deploy builds (see .vitepress/robots)
  // since Netlify headers can't be scoped by context in netlify.toml itself;
  // the noindex line rides in the same `/*` block the policy is written to.
  async buildEnd(siteConfig) {
    if (!UPLOAD_SOURCE_MAPS) {
      console.log(UPLOAD_SKIPPED_MESSAGE);
    }
    await writeFontPreloadLink(
      siteConfig.outDir,
      siteConfig.site.base,
      siteConfig.assetsDir,
    );
    await writeSiteHeaders(siteConfig.outDir, {
      environment: SENTRY_ENVIRONMENT,
      extraHeaderLines: getNoindexHeaderLines(),
    });
    // The upload plugin deletes uploaded maps; fail if any survive (see scan-source-maps.ts).
    assertBuildOutputHasNoSourceMaps(siteConfig.outDir);
  },
});
