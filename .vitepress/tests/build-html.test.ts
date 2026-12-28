// @vitest-environment node
// The build runs a real server-side render; happy-dom's stubbed network layer
// otherwise logs ECONNREFUSED noise during it, so this file uses Node.
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "vitepress";

import config from "../config";
import { SMOKE_BUILD_REUSE_DIR_ENV } from "./utils/buildReuse";
import { securityReportEndpoint } from "../csp/sitePolicy";
import {
  readEnforcedCsp,
  readGlobalHeaders,
} from "../../e2e/support/enforcedCsp";
import { runAxeOnHtml } from "./utils/axe";
import { PAGE_LAST_MODIFIED } from "../seo/pageLastModified";
import { scanBuildOutputForSourceMaps } from "../scan-source-maps";
import { UPLOAD_VARIABLES } from "../sentry-build";

// Asserts the tags survive `vitepress build` into the emitted HTML, not just the
// config.head array. config.test.ts already covers the config object; this closes
// the gap where a dropped head entry could green CI while shipping a page missing
// its structured data, canonical, or social metadata.

const PROJECT_ROOT = fileURLToPath(new URL("../../", import.meta.url));

// Cold vitepress build runs well over vitest's default 5s ceiling.
const BUILD_TIMEOUT_MS = 120_000;

const HEAD_CLOSE_TAG = "</head>";
const INDEX_HTML_FILE = "index.html";
// When a prior `vitepress build` already produced dist output, reuse it instead
// of compiling a second time. The Netlify deploy sets this to the published dir
// so a deploy build compiles the site once; CI and local runs leave it unset and
// the suite builds its own throwaway copy, keeping the smoke check self-contained.
const REUSE_BUILD_DIR_ENV = SMOKE_BUILD_REUSE_DIR_ENV;
const HTML_EXTENSION = ".html";
const HEADERS_FILE = "_headers";
const ASSETS_DIR = "assets";
// VitePress/Rollup stamp a base64url content hash segment (>= 8 chars, dot
// delimited) into every emitted asset filename, e.g. app.C3xK9-aQ.js or
// index.md.CdYTxh9z.lean.js. That hash is the property that makes /assets/*
// safe to cache immutably for a year, so match it anywhere in the name rather
// than only immediately before the final extension.
const CONTENT_HASH_FILENAME = /\.[A-Za-z0-9_-]{8,}\./;
const NOT_FOUND_HTML_FILE = "404.html";
const PRIVACY_HTML_FILE = "privacy.html";
const CSP_HEADER_NAME = "Content-Security-Policy";
const SHA256_SCRIPT_SOURCE = /'sha256-[A-Za-z0-9+/]+=*'/;
// The last artifact vitepress writes; it flushes after build() resolves, so we
// wait on it before cleanup to avoid an unhandled ENOENT racing the dir removal.
const SITEMAP_FILE = "sitemap.xml";
const SETTLE_TIMEOUT_MS = 10_000;
const SETTLE_POLL_MS = 50;
const HTTPS_PROTOCOL = "https:";
const SITE_ORIGIN_URL = "https://neonpixels.dev";
const PRIVACY_PAGE_URL = `${SITE_ORIGIN_URL}/privacy`;
const HOME_TITLE = "Neon Pixels — We build the missing apps";

const JSON_LD_BLOCK_PATTERN =
  /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;

const SCHEMA_ORG_CONTEXT = "https://schema.org";
const ORGANIZATION_TYPE = "Organization";

// Open Graph keys live on `property`, Twitter keys on `name`; matching the wrong
// attribute would let an og tag emitted as name="" (which crawlers ignore) pass.
const OG_ATTRIBUTE = "property";
const TWITTER_ATTRIBUTE = "name";
const NAME_ATTRIBUTE = "name";

// [attribute, key] tags that must be present and non-empty in the built <head>.
// A dropped head entry removes its whole tag, so requiring each key is what makes
// a silent regression fail.
const REQUIRED_META: ReadonlyArray<readonly [string, string]> = [
  [OG_ATTRIBUTE, "og:type"],
  [OG_ATTRIBUTE, "og:url"],
  [OG_ATTRIBUTE, "og:title"],
  [OG_ATTRIBUTE, "og:description"],
  [OG_ATTRIBUTE, "og:image"],
  [TWITTER_ATTRIBUTE, "twitter:card"],
  [TWITTER_ATTRIBUTE, "twitter:title"],
  [TWITTER_ATTRIBUTE, "twitter:description"],
  [TWITTER_ATTRIBUTE, "twitter:image"],
];

// Tags whose content must be an absolute https URL: crawlers reject a relative
// og:image/og:url/twitter:image, exactly what a base-URL refactor can produce.
const ABSOLUTE_URL_META: ReadonlyArray<readonly [string, string]> = [
  [OG_ATTRIBUTE, "og:url"],
  [OG_ATTRIBUTE, "og:image"],
  [TWITTER_ATTRIBUTE, "twitter:image"],
];

let buildOutDir = "";
let builtHead = "";
let builtIndexHtml = "";
// Only a build the suite created itself is cleaned up; a reused deploy dir is left
// in place because it is the artifact Netlify publishes.
let ownsBuildDir = false;
let generatedHeaders = "";

// A complete vitepress build emits the entry HTML, the sitemap (the last artifact
// it writes), and the generated _headers file; beforeAll reads all three, so
// requiring all three rejects a wrong dir or a build still in flight that an
// index.html-only check would accept, and keeps the reuse guard from letting a
// dir missing _headers through to a raw ENOENT.
const REQUIRED_BUILD_ARTIFACTS: readonly string[] = [
  INDEX_HTML_FILE,
  SITEMAP_FILE,
  HEADERS_FILE,
];

function reuseDirIsComplete(reuseDir: string) {
  return REQUIRED_BUILD_ARTIFACTS.every((artifact) =>
    existsSync(resolve(reuseDir, artifact)),
  );
}

// Returns the resolved reuse dir when the deploy pointed the suite at an existing
// build, or null when the suite should compile its own. Fails loud if the flag is
// set but the referenced build is missing or incomplete, rather than silently
// rebuilding or greening against a partial artifact.
function resolveReuseDir() {
  const rawValue = process.env[REUSE_BUILD_DIR_ENV];
  if (rawValue === undefined) {
    return null;
  }
  const configured = rawValue.trim();
  if (!configured) {
    throw new Error(
      `${REUSE_BUILD_DIR_ENV} is set but empty; unset it to build a fresh copy or point it at a complete build`,
    );
  }
  const reuseDir = resolve(PROJECT_ROOT, configured);
  if (reuseDirIsComplete(reuseDir)) {
    return reuseDir;
  }
  throw new Error(
    `${REUSE_BUILD_DIR_ENV}=${configured} but no complete build (${REQUIRED_BUILD_ARTIFACTS.join(", ")}) exists there`,
  );
}

// Resolved once so the containment guard compares against a normalized absolute
// path. resolve() collapses `.`/`..` and trailing separators; it does not follow
// symlinks, but every dir this suite deletes is built from this same tmpdir()
// string, so the two sides can't disagree on a symlinked temp root.
const OS_TMPDIR = resolve(tmpdir());
// mkdtempSync stamps this onto every build dir the suite creates; cleanupBuildDir
// requires it, so the two can't drift and a foreign dir is never a delete target.
const BUILD_DIR_PREFIX = "neonpixels-build-html-";

// True only when `candidate` resolves to a path strictly inside the OS temp dir.
// Segment-aware: a sibling like `<tmpdir>..foo` yields a relative path starting
// `..` and is correctly rejected, while a real child is kept. The tmpdir root
// itself returns false.
function isWithinTmpdir(candidate: string) {
  if (!candidate) {
    return false;
  }
  const relativePath = relative(OS_TMPDIR, resolve(candidate));
  if (!relativePath) {
    return false;
  }
  if (relativePath === "..") {
    return false;
  }
  if (relativePath.startsWith(`..${sep}`)) {
    return false;
  }
  // An absolute relative-path only arises on Windows across drive letters; a
  // cross-volume path is outside the temp root.
  return !isAbsolute(relativePath);
}

// True only for a dir this suite created: inside the OS temp dir and carrying the
// build-dir prefix. This is the verifiable form of "we own it" — independent of
// the caller-passed flag — so a reused Netlify publish dir can never satisfy it.
function isOwnedBuildDir(dir: string) {
  if (!isWithinTmpdir(dir)) {
    return false;
  }
  return basename(resolve(dir)).startsWith(BUILD_DIR_PREFIX);
}

// Removes a build tree only when the caller claims ownership AND the dir is one
// this suite actually created. The structural check is the backstop that keeps a
// refactor which mislabels a reused deploy build as owned from ever rmSync-ing a
// real dist directory. Returns whether the guard allowed the delete (assertable
// without inspecting the filesystem), not whether a dir was physically present.
function cleanupBuildDir(dir: string, owned: boolean) {
  if (!owned) {
    return false;
  }
  if (!isOwnedBuildDir(dir)) {
    return false;
  }
  rmSync(dir, { recursive: true, force: true });
  return true;
}

// Runs the guarded delete and fails loud if an owned dir survives it: that means
// the prefix/containment invariant drifted from what mkdtempSync stamped, leaking
// a temp tree. afterAll and the guard tests both drive this, so the loud path is
// covered rather than asserted by comment alone.
function finalizeBuildDir(dir: string, owned: boolean) {
  if (cleanupBuildDir(dir, owned)) {
    return;
  }
  if (!owned) {
    return;
  }
  throw new Error(`Owned build dir left in place by cleanup guard: ${dir}`);
}

// Returns the build dir plus whether the suite owns it (created it and may delete
// it) — an explicit value, not a hidden module-level side effect. A reused deploy
// build is not owned; a fresh throwaway dir is. It does not build: beforeAll
// records ownership from this return before awaiting the build, so a build that
// throws or times out still leaves afterAll able to clean an owned temp tree.
function resolveBuildDir() {
  const reuseDir = resolveReuseDir();
  if (reuseDir) {
    return { dir: reuseDir, owned: false };
  }
  // A throwaway dir under the same temp root the containment guard checks against,
  // so the suite never clobbers the real dist output.
  return { dir: mkdtempSync(join(OS_TMPDIR, BUILD_DIR_PREFIX)), owned: true };
}

// Compiles the site into an owned build dir, then waits for it to settle. Kept
// separate from resolveBuildDir so the external build tool sits behind its own
// seam and ownership is recorded before this await runs.
async function buildInto(outDir: string) {
  // A throwaway test build must never upload source maps to the real Sentry
  // project, even when the upload variables are exported in this shell.
  for (const name of UPLOAD_VARIABLES) {
    vi.stubEnv(name, "");
  }
  try {
    await build(PROJECT_ROOT, { outDir });
  } finally {
    vi.unstubAllEnvs();
  }
  await waitForBuildToSettle(outDir);
}

// Independent oracle: the exact textContent of every executable inline script the
// build emitted (scripts with a src or an application/ld+json type are excluded),
// so it is the set the enforced script-src hashes must cover. Quote-aware and
// whitespace-tolerant on the end tag so it is not strictly weaker than the code
// under test — a script the production extractor mishandles must still surface
// here rather than being skipped identically by both.
function executableInlineScriptBodies(html: string) {
  const bodies: string[] = [];
  for (const match of html.matchAll(
    /<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script\s*>/gi,
  )) {
    const attributes = match[1];
    if (/(?:^|\s)src\s*=/i.test(attributes)) {
      continue;
    }
    if (/(?:^|\s)type\s*=\s*["']?application\/ld\+json/i.test(attributes)) {
      continue;
    }
    if (match[2].trim() === "") {
      continue;
    }
    bodies.push(match[2]);
  }
  return bodies;
}

function readAllBuiltHtml(outDir: string) {
  return readdirSync(outDir, { recursive: true })
    .filter((name) => typeof name === "string" && name.endsWith(HTML_EXTENSION))
    .map((name) => readFileSync(resolve(outDir, name as string), "utf8"));
}

function directiveSources(policy: string, directiveName: string) {
  const directive = policy
    .split(";")
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.startsWith(`${directiveName} `));
  return directive ? directive.split(/\s+/).slice(1) : null;
}

// Independent oracle for the style hashes: the exact textContent of every inline
// <style> element in the built pages.
function inlineStyleBodies(html: string) {
  return [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map(
    (match) => match[1],
  );
}

// What no hash can cover: an inline style attribute, an event handler, or a
// javascript: URL. <script> and <style> bodies are removed first so their text
// cannot look like markup, and quoted attribute values are blanked so a value
// that merely contains the word `style=` is not a finding.
// Steps over quoted values so a legal `>` inside an attribute cannot end the tag early.
const QUOTE_AWARE_TAG = /<[a-z](?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
const UNHASHABLE_ATTRIBUTE = /\s(?:style|on[a-z]+)\s*=/i;
const JAVASCRIPT_URL = /=\s*["']?\s*javascript:/i;

function hasUnhashableAttribute(tag: string) {
  const withoutValues = tag.replace(/"[^"]*"|'[^']*'/g, '""');
  return UNHASHABLE_ATTRIBUTE.test(withoutValues) || JAVASCRIPT_URL.test(tag);
}

function unhashableMarkup(html: string) {
  const markup = html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "<script></script>")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "<style></style>");
  return (markup.match(QUOTE_AWARE_TAG) ?? []).filter(hasUnhashableAttribute);
}

function extractHead(html: string) {
  const closeIndex = html.indexOf(HEAD_CLOSE_TAG);
  if (closeIndex === -1) {
    throw new Error("Built index.html has no closing </head> tag");
  }
  return html.slice(0, closeIndex);
}

// Anchored on start-or-whitespace so `name` doesn't also match `data-name` etc.
// The attribute name is always a hardcoded literal below, never rendered input.
function attributeValue(tag: string, attribute: string) {
  const match = tag.match(new RegExp(`(?:^|\\s)${attribute}="([^"]*)"`));
  return match ? match[1] : null;
}

// Steps over quoted values so a legal `>` inside an attribute can't truncate the tag.
function tagsNamed(head: string, tagName: string) {
  return head.match(new RegExp(`<${tagName}\\b(?:[^>"]|"[^"]*")*>`, "g")) ?? [];
}

// Matches by the identifying attribute first, then reads content independently, so
// attribute order never matters. Duplicate keys are themselves a bug worth failing.
function findUniqueTag(
  head: string,
  tagName: string,
  attribute: string,
  key: string,
) {
  const matches = tagsNamed(head, tagName).filter(
    (tag) => attributeValue(tag, attribute) === key,
  );
  if (matches.length > 1) {
    throw new Error(
      `Built <head> has ${matches.length} ${tagName} tags for ${key}`,
    );
  }
  return matches[0] ?? null;
}

function metaContent(head: string, attribute: string, key: string) {
  const tag = findUniqueTag(head, "meta", attribute, key);
  if (!tag) {
    return null;
  }
  return attributeValue(tag, "content");
}

function canonicalHref(head: string) {
  const tag = findUniqueTag(head, "link", "rel", "canonical");
  if (!tag) {
    return null;
  }
  return attributeValue(tag, "href");
}

function parseJsonLd(raw: string) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`Unparseable JSON-LD block in built <head>`, {
      cause: error,
    });
  }
}

// Parses every ld+json block and returns the Organization node, tolerating
// extra blocks rather than assuming the @graph block renders first. The org
// and each project (issue #83) share one script tag as sibling nodes in a
// top-level @graph, so the Organization node carries no @context of its own —
// the caller reads that off the wrapping block instead.
function organizationJsonLd(head: string) {
  const blocks = [...head.matchAll(JSON_LD_BLOCK_PATTERN)].map((match) =>
    parseJsonLd(match[1]),
  );
  if (!blocks.length) {
    throw new Error("Built <head> is missing a JSON-LD script block");
  }
  const graphBlock = blocks.find((block) => Array.isArray(block["@graph"]));
  if (!graphBlock) {
    throw new Error("No JSON-LD @graph block in built <head>");
  }
  const organization = graphBlock["@graph"].find(
    (node: { "@type": string }) => node["@type"] === ORGANIZATION_TYPE,
  );
  if (!organization) {
    throw new Error("No Organization node in the built @graph JSON-LD block");
  }
  return { "@context": graphBlock["@context"], ...organization };
}

async function waitForBuildToSettle(outDir: string) {
  const sitemapPath = resolve(outDir, SITEMAP_FILE);
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  while (!existsSync(sitemapPath)) {
    if (Date.now() > deadline) {
      throw new Error(
        `Build did not emit ${SITEMAP_FILE} within settle window`,
      );
    }
    await delay(SETTLE_POLL_MS);
  }
}

beforeAll(async () => {
  const prepared = resolveBuildDir();
  // Record ownership before the await so afterAll cleans the temp tree even if the
  // build below throws or the hook times out.
  buildOutDir = prepared.dir;
  ownsBuildDir = prepared.owned;
  if (prepared.owned) {
    await buildInto(buildOutDir);
  }
  const indexHtml = readFileSync(resolve(buildOutDir, INDEX_HTML_FILE), "utf8");
  builtHead = extractHead(indexHtml);
  builtIndexHtml = indexHtml;
  generatedHeaders = readFileSync(resolve(buildOutDir, HEADERS_FILE), "utf8");
}, BUILD_TIMEOUT_MS);

afterAll(() => {
  finalizeBuildDir(buildOutDir, ownsBuildDir);
});

describe("built output source maps", () => {
  it("leaves no .map file or sourceMappingURL comment in the published output", () => {
    expect(scanBuildOutputForSourceMaps(buildOutDir)).toEqual([]);
  });
});

describe("built index.html head", () => {
  it("emits a canonical link with an absolute https href", () => {
    const href = canonicalHref(builtHead);
    expect(href, "canonical <link> missing from built HTML").not.toBeNull();
    expect(URL.canParse(href!), `canonical href not absolute: ${href}`).toBe(
      true,
    );
    expect(new URL(href!).protocol).toBe(HTTPS_PROTOCOL);
  });

  it("emits a parseable Organization JSON-LD block", () => {
    const structuredData = organizationJsonLd(builtHead);
    expect(structuredData["@context"]).toBe(SCHEMA_ORG_CONTEXT);
    expect(structuredData.url).toBeTruthy();
  });

  it.each(REQUIRED_META)("emits a non-empty %s=%s tag", (attribute, key) => {
    const content = metaContent(builtHead, attribute, key);
    expect(content, `${key} missing from built HTML`).not.toBeNull();
    expect(content!.trim().length).toBeGreaterThan(0);
  });

  it("declares color-scheme dark so native UI matches the dark-only theme", () => {
    expect(metaContent(builtHead, NAME_ATTRIBUTE, "color-scheme")).toBe("dark");
  });

  it.each(ABSOLUTE_URL_META)(
    "emits %s=%s as an absolute https URL",
    (attribute, key) => {
      const content = metaContent(builtHead, attribute, key);
      expect(content, `${key} missing from built HTML`).not.toBeNull();
      expect(URL.canParse(content!), `${key} not absolute: ${content}`).toBe(
        true,
      );
      expect(new URL(content!).protocol).toBe(HTTPS_PROTOCOL);
    },
  );
});

describe("built index.html footer", () => {
  it("server-renders a copyright year", () => {
    expect(builtIndexHtml).toMatch(/© 20\d{2} · built dark · shipped colorful/);
  });
});

// Closes the gap a config.head-only check would miss: proves the preload link
// survives into real build output, points at an asset that actually exists in
// dist/assets (not a stale or guessed hash), and reaches the 404 page too,
// since the hero wordmark also renders there.
describe("hero font preload", () => {
  // Mirrors findUniqueTag()'s "duplicate keys are themselves a bug worth
  // failing" convention: a stacked stale-plus-fresh preload (the exact case
  // the GENERATED_MARKER_ATTRIBUTE de-dupe in writeFontPreloadLink.ts guards
  // against) must fail this check, not silently pick the first match.
  function preloadLinkFor(head: string) {
    const matches = tagsNamed(head, "link").filter(
      (tag) =>
        attributeValue(tag, "rel") === "preload" &&
        attributeValue(tag, "as") === "font",
    );
    if (matches.length > 1) {
      throw new Error(`Built <head> has ${matches.length} font preload links`);
    }
    return matches[0];
  }

  function bundledCss() {
    const assetFiles = readdirSync(resolve(buildOutDir, ASSETS_DIR));
    return assetFiles
      .filter((file) => file.endsWith(".css"))
      .map((file) =>
        readFileSync(resolve(buildOutDir, ASSETS_DIR, file), "utf8"),
      )
      .join("\n");
  }

  it("preloads the critical Archivo 900 face with crossorigin set", () => {
    const linkTag = preloadLinkFor(builtHead);
    expect(linkTag, "no font preload <link> in built HTML").toBeTruthy();
    const href = attributeValue(linkTag!, "href")!;
    // A literal expectation independent of the source module's exported
    // pattern: the injector selects its file with that same regex, so
    // asserting against it here would pass even if the pattern itself were
    // pointed at the wrong font family/weight. This pins "Archivo 900" and a
    // real content hash as two separate, hand-written facts.
    expect(basename(href)).toMatch(/^archivo-latin-900-normal\./);
    expect(basename(href)).toMatch(CONTENT_HASH_FILENAME);
    expect(basename(href)).toMatch(/\.woff2$/);
    // Boolean attribute (no ="value"), so match its presence directly rather
    // than through attributeValue()'s ="..." pattern.
    expect(linkTag).toMatch(/(?:^|\s)crossorigin(?:\s|>)/);
  });

  it("points at a font file that actually exists in the built assets dir", () => {
    const linkTag = preloadLinkFor(builtHead)!;
    const href = attributeValue(linkTag, "href")!;
    const assetFiles = readdirSync(resolve(buildOutDir, ASSETS_DIR));
    expect(assetFiles).toContain(basename(href));
  });

  it("preloads the same file the built @font-face rule requests", () => {
    // The whole value of a font preload is that it matches what the CSS asks
    // for; if they diverge (e.g. an @fontsource layout change emitting a
    // second Archivo 900 latin file), the browser downloads a font nobody
    // uses, the hero still FOUTs, and every other assertion here stays green.
    // Scoped to the specific font-weight:900 @font-face block rather than "the
    // preloaded basename appears somewhere in the bundle", so a coincidental
    // hit against an unrelated rule (or another weight sharing a stylesheet)
    // can't false-pass this.
    const linkTag = preloadLinkFor(builtHead)!;
    const href = attributeValue(linkTag, "href")!;
    const archivo900Rule = [...bundledCss().matchAll(/@font-face\{[^}]*\}/g)]
      .map((match) => match[0])
      .find(
        (rule) => rule.includes("font-weight:900") && rule.includes("Archivo"),
      );
    expect(
      archivo900Rule,
      "no @font-face{font-weight:900} rule for Archivo in the built CSS",
    ).toBeTruthy();
    expect(
      archivo900Rule,
      "preloaded font is not referenced by the built @font-face rule",
    ).toContain(basename(href));
  });

  it("also preloads the same built asset on the 404 page", () => {
    const notFoundHtml = readFileSync(
      resolve(buildOutDir, NOT_FOUND_HTML_FILE),
      "utf8",
    );
    const notFoundLinkTag = preloadLinkFor(extractHead(notFoundHtml));
    expect(notFoundLinkTag, "no font preload <link> on 404.html").toBeTruthy();
    // Both pages must preload the exact same content-hashed asset, not merely
    // an asset matching the family/weight pattern, so a hash mismatch between
    // pages (e.g. a partial rebuild) fails here.
    const indexHref = attributeValue(preloadLinkFor(builtHead)!, "href");
    expect(attributeValue(notFoundLinkTag!, "href")).toBe(indexHref);
  });

  // Issue #149: the consent banner links to /privacy (rewritten by
  // netlify.toml to this file - see netlify.test.ts's "privacy policy
  // redirect" describe for that half). This closes the gap neither guard
  // covers alone: that VitePress actually emits the real page content, not
  // just that a redirect rule points somewhere.
  it("builds a real privacy.html carrying the policy content", () => {
    const privacyHtml = readFileSync(
      resolve(buildOutDir, "privacy.html"),
      "utf8",
    );
    expect(privacyHtml).toContain("Privacy Policy");
    expect(privacyHtml).toContain("Google Analytics");
  });

  // Issues #174 and #189: canonical/og:url/og:title/og:description used to be
  // global, so /privacy claimed the homepage as its canonical and got the
  // homepage's social card and blurb.
  describe("privacy.html per-page metadata", () => {
    let privacyHead = "";

    beforeAll(() => {
      privacyHead = extractHead(
        readFileSync(resolve(buildOutDir, "privacy.html"), "utf8"),
      );
    });

    it("canonicalizes to /privacy, without .html", () => {
      expect(canonicalHref(privacyHead)).toBe(PRIVACY_PAGE_URL);
    });

    it("shares /privacy as its og:url", () => {
      expect(metaContent(privacyHead, OG_ATTRIBUTE, "og:url")).toBe(
        PRIVACY_PAGE_URL,
      );
    });

    it("is listed in the sitemap as /privacy only", () => {
      const sitemap = readFileSync(resolve(buildOutDir, SITEMAP_FILE), "utf8");
      expect(sitemap).toContain(`<loc>${PRIVACY_PAGE_URL}</loc>`);
      expect(sitemap).not.toContain(HTML_EXTENSION);
    });

    it("lists each page's committed lastmod in the sitemap", () => {
      const sitemap = readFileSync(resolve(buildOutDir, SITEMAP_FILE), "utf8");
      const entries = sitemap.match(/<url>.*?<\/url>/gs) ?? [];
      expect(entries).toHaveLength(PAGE_LAST_MODIFIED.length);
      const expectedLastmods = Object.fromEntries(
        PAGE_LAST_MODIFIED.map((page) => [
          `${SITE_ORIGIN_URL}/${page.urlPath}`,
          `${page.lastmod}T00:00:00.000Z`,
        ]),
      );
      const actualLastmods = Object.fromEntries(
        entries.map((entry) => [
          entry.match(/<loc>(.*?)<\/loc>/)?.[1],
          entry.match(/<lastmod>(.*?)<\/lastmod>/)?.[1],
        ]),
      );
      expect(actualLastmods).toEqual(expectedLastmods);
    });

    it("points og:url at the canonical URL", () => {
      expect(metaContent(privacyHead, OG_ATTRIBUTE, "og:url")).toBe(
        canonicalHref(privacyHead),
      );
    });

    it("uses the privacy page title for og:title and twitter:title", () => {
      const homeTitle = metaContent(builtHead, OG_ATTRIBUTE, "og:title");
      const ogTitle = metaContent(privacyHead, OG_ATTRIBUTE, "og:title");
      expect(ogTitle).toContain("Privacy Policy");
      expect(ogTitle).not.toBe(homeTitle);
      expect(metaContent(privacyHead, TWITTER_ATTRIBUTE, "twitter:title")).toBe(
        ogTitle,
      );
    });

    it("uses the privacy page description for og:description and twitter:description", () => {
      const homeDescription = metaContent(
        builtHead,
        OG_ATTRIBUTE,
        "og:description",
      );
      const ogDescription = metaContent(
        privacyHead,
        OG_ATTRIBUTE,
        "og:description",
      );
      expect(ogDescription).toContain("Google Analytics");
      expect(ogDescription).not.toBe(homeDescription);
      expect(
        metaContent(privacyHead, TWITTER_ATTRIBUTE, "twitter:description"),
      ).toBe(ogDescription);
    });

    it("emits each description tag exactly once", () => {
      expect(privacyHead.match(/property="og:description"/g)).toHaveLength(1);
      expect(privacyHead.match(/name="twitter:description"/g)).toHaveLength(1);
    });
  });

  describe("404 page metadata", () => {
    it("does not canonicalize the 404 page to itself", () => {
      const notFoundHead = extractHead(
        readFileSync(resolve(buildOutDir, NOT_FOUND_HTML_FILE), "utf8"),
      );
      expect(canonicalHref(notFoundHead)).toBeNull();
      expect(metaContent(notFoundHead, OG_ATTRIBUTE, "og:url")).toBeNull();
    });

    it("tells crawlers not to index the 404 page", () => {
      const notFoundHead = extractHead(
        readFileSync(resolve(buildOutDir, NOT_FOUND_HTML_FILE), "utf8"),
      );
      expect(metaContent(notFoundHead, "name", "robots")).toBe(
        "noindex, follow",
      );
      expect(notFoundHead).toContain("<title>404 | Neon Pixels</title>");
    });
  });

  describe("homepage per-page metadata", () => {
    it("emits each description tag exactly once, with the global description", () => {
      expect(metaContent(builtHead, OG_ATTRIBUTE, "og:description")).toBe(
        config.description,
      );
      expect(
        metaContent(builtHead, TWITTER_ATTRIBUTE, "twitter:description"),
      ).toBe(config.description);
      expect(builtHead.match(/property="og:description"/g)).toHaveLength(1);
      expect(builtHead.match(/name="twitter:description"/g)).toHaveLength(1);
    });

    it("keeps the canonical as the bare domain, matching og:url", () => {
      expect(canonicalHref(builtHead)).toBe(SITE_ORIGIN_URL);
      expect(metaContent(builtHead, OG_ATTRIBUTE, "og:url")).toBe(
        SITE_ORIGIN_URL,
      );
    });

    it("keeps the tagline as og:title and twitter:title, distinct from the image alt", () => {
      const ogTitle = metaContent(builtHead, OG_ATTRIBUTE, "og:title");
      expect(ogTitle).toBe(HOME_TITLE);
      expect(metaContent(builtHead, TWITTER_ATTRIBUTE, "twitter:title")).toBe(
        HOME_TITLE,
      );
      expect(metaContent(builtHead, OG_ATTRIBUTE, "og:image:alt")).not.toBe(
        ogTitle,
      );
    });
  });
});

// Netlify's contact-form support (issue #150) works by having a bot scan the
// *built, static* HTML at deploy time for a <form data-netlify="true">; a form
// that only ever materializes after client-side hydration would never be
// registered, and every runtime submission would 404. This closes that gap by
// asserting on the real production build output, not just a component mount.
describe("Netlify Forms static markup", () => {
  function contactForm(html: string) {
    const match = html.match(/<form\b[^>]*name="contact"[^>]*>/);
    return match ? match[0] : null;
  }

  it("ships a statically-detectable <form data-netlify> on the built home page", () => {
    const formTag = contactForm(builtIndexHtml);
    expect(formTag, 'no name="contact" form in built index.html').toBeTruthy();
    expect(formTag).toMatch(/data-netlify="true"/);
    expect(formTag).toMatch(/method="POST"/);
    // The server-side honeypot filter (as opposed to the client-side JS
    // check) keys off this attribute; a bot that posts natively, bypassing
    // the fetch handler entirely, is only caught if it ships on the tag.
    expect(formTag).toMatch(/data-netlify-honeypot="bot-field"/);
  });

  it("ships the hidden form-name input Netlify needs to match a submission to the form", () => {
    expect(builtIndexHtml).toMatch(
      /<input[^>]*type="hidden"[^>]*name="form-name"[^>]*value="contact"[^>]*>/,
    );
  });

  it("ships an accessible honeypot field for spam filtering", () => {
    expect(builtIndexHtml).toMatch(/<input[^>]*name="bot-field"[^>]*>/);
    // The honeypot's wrapper must render aria-hidden and visually hidden in
    // the actual build output, not only in the component's source — a
    // template typo here would otherwise expose it to real visitors. Matches
    // the opening <p ...> tag's attributes independently of the honeypot
    // input's position/order within it (rather than requiring an exact,
    // literal `<p class="hidden" aria-hidden="true">` prefix), so a harmless
    // attribute reordering or an added class doesn't false-fail this, while
    // bounding the search to content up to that <p>'s own closing tag (not a
    // lazy match with no end boundary) so an unrelated, earlier <p> elsewhere
    // on the page can't make this pass when the honeypot's own wrapper is
    // missing the attribute.
    const honeypotWrapperMatch = builtIndexHtml.match(
      /<p\b([^>]*)>((?:(?!<\/p>)[\s\S])*name="bot-field"(?:(?!<\/p>)[\s\S])*)<\/p>/,
    );
    expect(honeypotWrapperMatch, "no honeypot wrapper <p> found").toBeTruthy();
    const honeypotWrapperAttributes = honeypotWrapperMatch![1];
    expect(honeypotWrapperAttributes).toMatch(/aria-hidden="true"/);
    expect(honeypotWrapperAttributes).toMatch(/class="[^"]*\bhidden\b[^"]*"/);
  });
});

// Creates a throwaway dir seeded with the given build artifacts, runs the
// assertion against it, and always removes the tree — even if a fixture write or
// the assertion throws. Centralizes the near-identical stub-build fixtures below
// so they can't drift or leak a temp dir on a mid-setup failure.
function withStubBuildDir(
  prefix: string,
  artifacts: readonly string[],
  assertion: (_dir: string) => void,
) {
  const dir = mkdtempSync(join(OS_TMPDIR, prefix));
  try {
    artifacts.forEach((artifact) => {
      writeFileSync(resolve(dir, artifact), "<stub/>");
    });
    assertion(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The deploy only compiles once when this resolution is honest: reuse a complete
// build, ignore the unset flag, and refuse an incomplete dir. CI never sets the
// flag, so without these cases the reuse path would first run in production.
describe("reuse-dir resolution", () => {
  const originalValue = process.env[REUSE_BUILD_DIR_ENV];

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env[REUSE_BUILD_DIR_ENV];
      return;
    }
    process.env[REUSE_BUILD_DIR_ENV] = originalValue;
  });

  it("returns null when the reuse flag is unset", () => {
    delete process.env[REUSE_BUILD_DIR_ENV];
    expect(resolveReuseDir()).toBeNull();
  });

  it("throws when the reuse flag is set but empty", () => {
    process.env[REUSE_BUILD_DIR_ENV] = "";
    expect(() => resolveReuseDir()).toThrow(REUSE_BUILD_DIR_ENV);
  });

  it("returns the resolved dir when it holds a complete build", () => {
    withStubBuildDir(
      "neonpixels-reuse-ok-",
      REQUIRED_BUILD_ARTIFACTS,
      (completeDir) => {
        process.env[REUSE_BUILD_DIR_ENV] = completeDir;
        expect(resolveReuseDir()).toBe(completeDir);
      },
    );
  });

  // Production passes a relative value (`.vitepress/dist`); this proves it
  // anchors to the project root, not the shell's cwd, so vitest launched from a
  // subdirectory still resolves the same dist. The build lives under tmpdir (not
  // the repo tree) and is reached via a project-root-relative path.
  it("resolves a relative reuse dir against the project root", () => {
    withStubBuildDir(
      "neonpixels-reuse-rel-",
      REQUIRED_BUILD_ARTIFACTS,
      (completeDir) => {
        process.env[REUSE_BUILD_DIR_ENV] = relative(PROJECT_ROOT, completeDir);
        expect(resolveReuseDir()).toBe(completeDir);
      },
    );
  });

  // Seeds every required artifact except _headers, so this also guards the
  // completeness check against dropping the _headers requirement that beforeAll
  // depends on.
  it("throws when the reuse flag points at an incomplete build", () => {
    withStubBuildDir(
      "neonpixels-reuse-bad-",
      [INDEX_HTML_FILE, SITEMAP_FILE],
      (partialDir) => {
        process.env[REUSE_BUILD_DIR_ENV] = partialDir;
        expect(() => resolveReuseDir()).toThrow(REUSE_BUILD_DIR_ENV);
      },
    );
  });

  // Not-owned is what keeps afterAll from deleting Netlify's publish dir.
  it("reports a reused build dir as not owned", () => {
    withStubBuildDir(
      "neonpixels-reuse-owned-",
      REQUIRED_BUILD_ARTIFACTS,
      (completeDir) => {
        process.env[REUSE_BUILD_DIR_ENV] = completeDir;
        expect(resolveBuildDir()).toEqual({ dir: completeDir, owned: false });
      },
    );
  });

  it("reports a fresh build dir as owned and guard-recognized", () => {
    delete process.env[REUSE_BUILD_DIR_ENV];
    const { dir, owned } = resolveBuildDir();
    try {
      expect(owned).toBe(true);
      expect(isOwnedBuildDir(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The delete in afterAll is a footgun: point buildOutDir at the Netlify publish
// dir and a naive rmSync wipes the deploy. These cases pin the guard so ownership
// is explicit and a non-tmpdir path is never removed, even when flagged owned.
describe("build-dir cleanup guard", () => {
  // Siblings of the temp root: outside it by construction, so these hold on any
  // machine regardless of where HOME or the repo tree live, and nothing is
  // created on disk. The prefixed one models a reused dist dir mislabeled owned.
  const OUTSIDE_TMPDIR = resolve(OS_TMPDIR, "..", "neonpixels-outside-tmp");
  const PREFIXED_OUTSIDE_TMPDIR = resolve(
    OS_TMPDIR,
    "..",
    `${BUILD_DIR_PREFIX}dist`,
  );

  it("treats a child of the OS tmpdir as contained", () => {
    withStubBuildDir(BUILD_DIR_PREFIX, [], (dir) => {
      expect(isWithinTmpdir(dir)).toBe(true);
    });
  });

  it("does not treat the OS tmpdir root itself as contained", () => {
    expect(isWithinTmpdir(tmpdir())).toBe(false);
  });

  // The most destructive input: the direct parent of tmpdir (e.g. /var/folders/ab
  // or `/`). Drop the `=== ".."` check and this is what the guard would rmSync.
  it("does not treat the parent of the OS tmpdir as contained", () => {
    expect(isWithinTmpdir(resolve(OS_TMPDIR, ".."))).toBe(false);
  });

  it("does not treat a path outside the OS tmpdir as contained", () => {
    expect(isWithinTmpdir(OUTSIDE_TMPDIR)).toBe(false);
  });

  // An empty path must not resolve to cwd (which can itself sit under tmpdir when
  // the suite runs from a temp checkout) and become deletable.
  it("treats an empty path as neither contained nor deletable", () => {
    expect(isWithinTmpdir("")).toBe(false);
    expect(cleanupBuildDir("", true)).toBe(false);
  });

  it("removes an owned build dir inside the OS tmpdir", () => {
    withStubBuildDir(BUILD_DIR_PREFIX, [], (dir) => {
      expect(cleanupBuildDir(dir, true)).toBe(true);
      expect(existsSync(dir)).toBe(false);
    });
  });

  it("leaves a build dir the caller does not own in place", () => {
    withStubBuildDir(BUILD_DIR_PREFIX, [], (dir) => {
      expect(cleanupBuildDir(dir, false)).toBe(false);
      expect(existsSync(dir)).toBe(true);
    });
  });

  // Prefix branch (as opposed to the containment branch tested next).
  it("never deletes a foreign dir even when the caller claims ownership", () => {
    withStubBuildDir("neonpixels-foreign-", [], (dir) => {
      expect(cleanupBuildDir(dir, true)).toBe(false);
      expect(existsSync(dir)).toBe(true);
    });
  });

  // Containment branch (the literal footgun): a build-prefixed path outside the
  // temp tree — the shape a reused Netlify publish dir takes — is never deleted
  // even when flagged owned. Drop the tmpdir check and only this case fails.
  it("never deletes a build-prefixed dir outside the OS tmpdir when owned", () => {
    expect(cleanupBuildDir(PREFIXED_OUTSIDE_TMPDIR, true)).toBe(false);
  });

  it("finalizes an owned build dir by removing it", () => {
    withStubBuildDir(BUILD_DIR_PREFIX, [], (dir) => {
      finalizeBuildDir(dir, true);
      expect(existsSync(dir)).toBe(false);
    });
  });

  it("does not throw when finalizing an unowned dir", () => {
    expect(() => finalizeBuildDir(OUTSIDE_TMPDIR, false)).not.toThrow();
  });

  it("throws loud when an owned dir escapes the cleanup guard", () => {
    expect(() => finalizeBuildDir(PREFIXED_OUTSIDE_TMPDIR, true)).toThrow(
      PREFIXED_OUTSIDE_TMPDIR,
    );
  });
});

describe("generated enforced CSP header", () => {
  it("emits a Content-Security-Policy header scoped to /*, not report-only", () => {
    expect(readGlobalHeaders(generatedHeaders)[CSP_HEADER_NAME]).toBeTruthy();
    expect(generatedHeaders).not.toContain("Report-Only");
  });

  it("carries hashes and no 'unsafe-inline' in script-src and style-src", () => {
    const policy = readEnforcedCsp(generatedHeaders);
    for (const directive of ["script-src", "style-src"]) {
      const sources = directiveSources(policy, directive);
      expect(sources, `no ${directive} in the policy`).not.toBeNull();
      expect(sources!.some((source) => SHA256_SCRIPT_SOURCE.test(source))).toBe(
        true,
      );
      expect(sources).not.toContain("'unsafe-inline'");
    }
  });

  it("hashes every executable inline script across all built pages", () => {
    const value = readEnforcedCsp(generatedHeaders);
    const bodies = readAllBuiltHtml(buildOutDir).flatMap(
      executableInlineScriptBodies,
    );
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      const digest = createHash("sha256").update(body, "utf8").digest("base64");
      expect(value).toContain(`'sha256-${digest}'`);
    }
  });

  it("hashes every inline style element across all built pages", () => {
    const value = readEnforcedCsp(generatedHeaders);
    const bodies = readAllBuiltHtml(buildOutDir).flatMap(inlineStyleBodies);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      const digest = createHash("sha256").update(body, "utf8").digest("base64");
      expect(value).toContain(`'sha256-${digest}'`);
    }
  });

  it("leaves no style attribute, event handler or javascript: URL in any built page", () => {
    for (const html of readAllBuiltHtml(buildOutDir)) {
      expect(unhashableMarkup(html)).toEqual([]);
    }
  });

  it("reports violations to the Sentry security endpoint", () => {
    const policy = readEnforcedCsp(generatedHeaders);
    const endpoint = directiveSources(policy, "report-uri")?.[0] ?? "";
    expect([
      securityReportEndpoint("production"),
      securityReportEndpoint("preview"),
      securityReportEndpoint("development"),
    ]).toContain(endpoint);
    expect(generatedHeaders).toMatch(
      /^ {2}Reporting-Endpoints: csp-endpoint="/m,
    );
  });
});

describe("shipped immutable asset caching", () => {
  // Two-space indent is pinned literally: a blank line between the path and the
  // header terminates the rule block for Netlify, so `\s+` (which matches \n)
  // would green a malformed file that ships no Cache-Control at all.
  it("ships the hand-written /assets/* immutable Cache-Control rule", () => {
    expect(generatedHeaders).toMatch(
      /^\/assets\/\*\n {2}Cache-Control: public, max-age=31536000, immutable$/m,
    );
  });

  // The year-long immutable cache is only safe because every /assets/ file is
  // content-hashed, so its URL's bytes never change. If VitePress ever emitted an
  // un-hashed file there, this rule would pin a stale copy for a year — guard the
  // invariant the header depends on rather than trusting the comment.
  it("only ships content-hashed filenames under /assets/", () => {
    // Prove the matcher actually discriminates, so it can't silently rot into a
    // regex that greens on un-hashed names.
    expect("app.js").not.toMatch(CONTENT_HASH_FILENAME);
    expect("style.css").not.toMatch(CONTENT_HASH_FILENAME);
    expect("app.C3xK9-aQ.js").toMatch(CONTENT_HASH_FILENAME);

    const assetsDir = resolve(buildOutDir, ASSETS_DIR);
    const assetFiles = readdirSync(assetsDir, {
      recursive: true,
      withFileTypes: true,
    }).filter((entry) => entry.isFile());
    expect(assetFiles.length).toBeGreaterThan(0);
    for (const assetFile of assetFiles) {
      expect(assetFile.name).toMatch(CONTENT_HASH_FILENAME);
    }
  });

  // The netlify.toml override guard for this same invariant is a static config
  // check with no dependency on the build output, so it lives in
  // netlify.test.ts (see "shipped immutable asset caching" there) instead of
  // gating it behind this suite's 120s VitePress build.
  //
  // The noindex header ownership guards (netlify.toml and public/_headers
  // never declaring their own X-Robots-Tag) are the same kind of static,
  // build-independent check, so they live in netlify.test.ts too — see
  // "noindex header ownership" there.
});

// Renders the built pages into jsdom and runs axe-core. Complements the static
// a11y guards (wcag-text-contrast, component-focus, eslint-a11y) with a real rule
// engine over the emitted DOM. Reuses the smoke build above, so no second build.
const AXE_PAGES = [
  { name: "/", file: INDEX_HTML_FILE },
  { name: "/privacy", file: PRIVACY_HTML_FILE },
  { name: "/404", file: NOT_FOUND_HTML_FILE },
] as const;

describe("axe accessibility (WCAG 2.1 A/AA) on built pages", () => {
  it("covers every top-level built HTML page", () => {
    const builtPages = readdirSync(buildOutDir)
      .filter((name) => name.endsWith(HTML_EXTENSION))
      .sort();
    expect(AXE_PAGES.map((page) => page.file).sort()).toEqual(builtPages);
  });

  it.each(AXE_PAGES)("has no violations on $name", async ({ file }) => {
    const html = readFileSync(resolve(buildOutDir, file), "utf8");
    expect(await runAxeOnHtml(html)).toEqual([]);
  });

  it("detects a violation when one is introduced", async () => {
    // Anchor on the real element's id: a bare `<main` also appears inside an
    // HTML comment in the built output, so the injection would land in the comment.
    const broken = readFileSync(
      resolve(buildOutDir, INDEX_HTML_FILE),
      "utf8",
    ).replace(
      '<main id="main-content"',
      '<img src="x.png"><main id="main-content"',
    );
    expect(broken).toContain('<img src="x.png">');
    const ids = (await runAxeOnHtml(broken)).map((violation) => violation.id);
    expect(ids).toContain("image-alt");
  });
});
