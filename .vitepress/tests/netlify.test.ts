import { beforeAll, describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { SMOKE_BUILD_REUSE_DIR_ENV } from "./utils/buildReuse";
import { SENTRY_INGEST_ORIGIN } from "../sentry-dsn";
import { securityReportEndpoint } from "../csp/sitePolicy";
import { readGlobalHeaders } from "../../e2e/support/enforcedCsp";
import { generateFixtureHeaders } from "./utils/generatedHeaders";

const NETLIFY_CONFIG_PATH = resolve(process.cwd(), "netlify.toml");
const HAND_WRITTEN_HEADERS_PATH = resolve(process.cwd(), "public/_headers");
const NVMRC_PATH = resolve(process.cwd(), ".nvmrc");
// Netlify also honours .node-version and .tool-versions (mise/asdf), and reads
// either in preference to .nvmrc, so their presence would silently split the
// single source of truth this test exists to protect.
const NODE_VERSION_FILE_PATH = resolve(process.cwd(), ".node-version");
const TOOL_VERSIONS_PATH = resolve(process.cwd(), ".tool-versions");
const TOOL_VERSIONS_NODE = /^(?:nodejs|node)\s/m;

// Read once at module scope, matching this file's existing convention.
const NETLIFY_CONFIG = readFileSync(NETLIFY_CONFIG_PATH, "utf8");

// The deploy must compile the site exactly once: `npm run build` produces the
// publish dir, then the smoke suite reuses it via SMOKE_BUILD_REUSE_DIR instead
// of compiling a throwaway second copy (see build-html.test.ts). Regressing to a
// separate build step would double the cold-build time this guard exists to stop.
const BUILD_SCRIPT_INVOCATION = "npm run build";
const TEST_SCRIPT_INVOCATION = "npm run test:ci";
// Counts `npm run build` only as a whole script name, so `npm run build:foo`
// neither inflates the count nor passes as the real build.
const BUILD_SCRIPT_PATTERN = /npm run build(?![\w:-])/g;
// The site compiles only via the build script; a bare `vitepress build` in the
// command would be a second compile the reuse wiring is meant to remove.
const DIRECT_COMPILE_INVOCATION = "vitepress build";

// Slice to the [build] table so a `command`/`publish` override in a
// [context.*] table can't make the guard assert against a line the deploy
// never runs.
function readBuildTable() {
  const lines = NETLIFY_CONFIG.split("\n");
  const start = lines.findIndex((line) => line.trim() === "[build]");
  if (start === -1) {
    throw new Error("netlify.toml has no [build] table");
  }
  const rest = lines.slice(start + 1);
  const nextTable = rest.findIndex((line) => /^\s*\[/.test(line));
  const end = nextTable === -1 ? rest.length : nextTable;
  return rest.slice(0, end).join("\n");
}

const BUILD_TABLE = readBuildTable();

function readProductionTable() {
  const lines = NETLIFY_CONFIG.split("\n");
  const start = lines.findIndex(
    (line) => line.trim() === "[context.production]",
  );
  if (start === -1) {
    throw new Error("netlify.toml has no [context.production] table");
  }
  const rest = lines.slice(start + 1);
  const nextTable = rest.findIndex((line) => /^\s*\[/.test(line));
  const end = nextTable === -1 ? rest.length : nextTable;
  return rest.slice(0, end).join("\n");
}

const PRODUCTION_TABLE = readProductionTable();

// Regex metacharacters have no meaning in a TOML key, so escape any that
// appear before interpolating into a pattern — otherwise a key containing
// one (e.g. a dotted key passed in whole) would silently change what the
// pattern matches instead of being matched literally.
function escapeForRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readBuildTableValue(key: string) {
  const match = BUILD_TABLE.match(
    new RegExp(`^\\s*${escapeForRegExp(key)}\\s*=\\s*"([^"]*)"`, "m"),
  );
  if (!match) {
    throw new Error(`netlify.toml [build] has no ${key} value`);
  }
  return match[1];
}

// Blanks the interior of every *value* quoted string on a line — a quoted
// key is left untouched, recognized by its closing quote being immediately
// followed by `=`. Without this, key-shaped text or a stray `#` inside a
// value (e.g. a header value mentioning another header's name, or a URL
// fragment) could be mistaken for a real assignment or a comment marker
// anywhere in the value, not just flush against its opening quote. Doesn't
// handle a backslash-escaped quote inside a double-quoted string, or a
// triple-quoted multi-line string (both would need cross-line state) — no
// value any of these guards read uses either form today, so treat both as a
// known gap rather than a silently-covered case.
function blankQuotedValues(line: string) {
  let sanitized = "";
  let index = 0;
  while (index < line.length) {
    const character = line[index];
    const isQuoteChar = character === '"' || character === "'";
    if (!isQuoteChar) {
      sanitized += character;
      index += 1;
      continue;
    }
    const closingIndex = line.indexOf(character, index + 1);
    if (closingIndex === -1) {
      sanitized += line.slice(index);
      break;
    }
    const isQuotedKey = /^\s*=/.test(line.slice(closingIndex + 1));
    sanitized += isQuotedKey
      ? line.slice(index, closingIndex + 1)
      : "_".repeat(closingIndex + 1 - index);
    index = closingIndex + 1;
  }
  return sanitized;
}

// Strips a trailing TOML comment so a comment-only mention of a key ("#
// NODE_VERSION = ...") is never mistaken for a live assignment. Assumes
// quoted values have already been blanked (see blankQuotedValues), so any
// `#` remaining is a real comment marker rather than one embedded in a
// value.
function stripComment(line: string) {
  return line.split("#", 1)[0];
}

type KeyAssignmentOptions = {
  // TOML keys are themselves case-sensitive, but a key that becomes an HTTP
  // header name (e.g. Cache-Control, X-Robots-Tag) is applied
  // case-insensitively by the browser/CDN regardless of how it's spelled in
  // the file, so guards over those keys must match case-insensitively too.
  caseInsensitive?: boolean;
};

// Builds a pattern matching `key = ` in any form TOML allows the assignment
// to appear: a bare top-level key, a dotted key (`table.key = ...`), a
// single- or double-quoted key, or a key nested inside an inline table
// (`{ key = ..., other = ... }`). Deliberately not line-anchored — an
// inline-table entry is a single valid TOML construct that can start
// mid-line, and a `^`-anchored pattern would let it slip past every guard
// built on top of it. Always global, so a caller counting occurrences can
// walk every match on a line instead of stopping at the first. The quote
// around the key is captured and backreferenced (rather than matched as an
// independent `['"]?` on each side) so an unmatched opening quote can't
// stand in for the required delimiter.
function buildKeyAssignmentPattern(key: string, caseInsensitive: boolean) {
  const escapedKey = escapeForRegExp(key);
  return new RegExp(
    `(?:^|[\\s{,.])(?:(['"])${escapedKey}\\1|${escapedKey})\\s*=`,
    `g${caseInsensitive ? "i" : ""}`,
  );
}

// Runs the two sanitizing passes every key-assignment guard needs before
// matching: blank out quoted values (so key-shaped text or a `#` inside one
// can't be mistaken for the real thing), then strip whatever comment
// remains.
function sanitizeForKeyMatching(line: string) {
  return stripComment(blankQuotedValues(line));
}

// Counts live assignments of `key` across every line of `source`, in any
// TOML form `buildKeyAssignmentPattern` recognizes, so a `command`/`publish`
// override hidden in another table — including inside an inline table — can
// be compared against the count inside [build]. Counts matches, not
// matching lines, so two assignments of the same key packed onto one line
// (e.g. two inline tables) aren't undercounted as one.
function countKeyDefinitions(
  source: string,
  key: string,
  { caseInsensitive = false }: KeyAssignmentOptions = {},
) {
  const pattern = buildKeyAssignmentPattern(key, caseInsensitive);
  return source
    .split("\n")
    .reduce(
      (total, line) =>
        total + [...sanitizeForKeyMatching(line).matchAll(pattern)].length,
      0,
    );
}

// True when `key` is assigned anywhere on this line, in any of the forms
// `countKeyDefinitions` recognizes. Delegates rather than re-running
// `buildKeyAssignmentPattern` + `.test()` itself: a `g`-flagged pattern is
// stateful via `lastIndex` across repeated `.test()` calls on the *same*
// RegExp instance, so counting matches and taking `> 0` is the safe way to
// reuse the same building block without that hazard resurfacing if this
// function is ever changed to reuse a pattern across calls.
function lineHasKeyAssignment(
  line: string,
  key: string,
  options: KeyAssignmentOptions = {},
) {
  return countKeyDefinitions(line, key, options) > 0;
}

// The Node version lives in .nvmrc only (read by CI and Netlify alike). This
// test is the sole in-repo record of which major we build on, so it pins the
// major and the exact-patch shape; a drift to another major (or a floating
// value) fails here. An optional leading `v` is accepted — nvm, setup-node,
// and Netlify all take it.
const EXPECTED_NODE_MAJOR = 26;
const EXACT_NODE_VERSION = /^v?\d+\.\d+\.\d+$/;

// Returns the 1-based line number of a NODE_VERSION pin (in any form
// Netlify parses: a section key, a quoted key, a dotted key, or an
// inline-table entry), or undefined if none, so a failure points at where to
// look rather than at a comment-stripped fragment.
function findNodeVersionPinLine() {
  const index = NETLIFY_CONFIG.split("\n").findIndex((line) =>
    lineHasKeyAssignment(line, "NODE_VERSION"),
  );
  return index === -1 ? undefined : index + 1;
}

function readNodeMajor(version: string) {
  return Number(version.replace(/^v/, "").split(".")[0]);
}

// One year is the recommended HSTS floor for an HTTPS-only site; we serve two.
const HSTS_MIN_MAX_AGE_SECONDS = 31536000;

// Every powerful feature the site never uses is denied for itself and all
// embeds. interest-cohort (FLoC) is deliberately absent: Chrome removed it and
// now warns "Unrecognized feature" for it; browsing-topics is the live opt-out.
const DENIED_PERMISSIONS = [
  "camera",
  "microphone",
  "geolocation",
  "payment",
  "usb",
  "browsing-topics",
  "accelerometer",
  "gyroscope",
  "magnetometer",
  "midi",
  "serial",
  "hid",
  "bluetooth",
  "display-capture",
  "xr-spatial-tracking",
];
const PERMISSIONS_POLICY = DENIED_PERMISSIONS.map(
  (feature) => `${feature}=()`,
).join(", ");

// Written by the build into the publish dir's _headers (.vitepress/csp), so they
// are asserted against the generated output below.
const GENERATED_STATIC_HEADERS = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": PERMISSIONS_POLICY,
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
};

// The only response headers netlify.toml still sets. Every header above, the
// Content-Security-Policy and Reporting-Endpoints belong to the build, so each
// header is set in exactly one place.
const NETLIFY_TOML_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const BUILD_OWNED_HEADER_NAMES = [
  ...Object.keys(GENERATED_STATIC_HEADERS),
  "Content-Security-Policy",
  "Content-Security-Policy-Report-Only",
  "Reporting-Endpoints",
];

const HEADER_LINE = /^\s*([\w-]+)\s*=\s*"([^"]*)"/;

const HEADERS_TABLE_START = /^\s*\[\[headers\]\]/;
const ANY_TABLE_START = /^\s*\[/;
const HEADERS_VALUES_START = /^\s*\[headers\.values\]/;
const GLOBAL_FOR_LINE = /^\s*for\s*=\s*"\/\*"/;

// Slice to the [headers.values] table nested under the [[headers]] block
// whose `for` matches "/*", mirroring readBuildTable() above: a more specific
// block (e.g. `for = "/assets/*"`) added later in the file would otherwise
// let a stray duplicate key silently overwrite the value this suite actually
// needs to assert on, passing green while the deploy serves a different
// value for that path. Takes the config text as a parameter (rather than
// reading the module-level NETLIFY_CONFIG directly) so it can be driven with
// fixtures in tests.
function readGlobalHeadersTable(config: string) {
  const lines = config.split("\n");
  const forLineIndex = lines.findIndex((line) => GLOBAL_FOR_LINE.test(line));
  if (forLineIndex === -1) {
    throw new Error('netlify.toml has no [[headers]] block for "/*"');
  }
  // Confirm that `for` line actually sits inside a [[headers]] table, not
  // some other table that happens to define a same-named key.
  const precedingTables = lines
    .slice(0, forLineIndex)
    .filter((line) => ANY_TABLE_START.test(line));
  const nearestTable = precedingTables.at(-1);
  if (!nearestTable || !HEADERS_TABLE_START.test(nearestTable)) {
    throw new Error(
      'Found `for = "/*"` outside of a [[headers]] table in netlify.toml',
    );
  }
  // Bound the search for [headers.values] to lines still inside this
  // [[headers]] block (up to the next [[headers]] table), so a /* block
  // missing its own [headers.values] table can't fall through and pick up a
  // later, more specific block's values instead.
  const afterFor = lines.slice(forLineIndex + 1);
  const blockEnd = afterFor.findIndex((line) => HEADERS_TABLE_START.test(line));
  const block = blockEnd === -1 ? afterFor : afterFor.slice(0, blockEnd);
  const valuesStart = block.findIndex((line) =>
    HEADERS_VALUES_START.test(line),
  );
  if (valuesStart === -1) {
    throw new Error('The "/*" [[headers]] block has no [headers.values] table');
  }
  const rest = block.slice(valuesStart + 1);
  const nextTable = rest.findIndex((line) => ANY_TABLE_START.test(line));
  const end = nextTable === -1 ? rest.length : nextTable;
  return rest.slice(0, end).join("\n");
}

function parseHeaders(config: string) {
  const globalHeadersTable = readGlobalHeadersTable(config);
  const headers = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const line of globalHeadersTable.split("\n")) {
    const match = line.match(HEADER_LINE);
    if (!match) {
      continue;
    }
    if (headers.has(match[1])) {
      duplicates.add(match[1]);
      continue;
    }
    headers.set(match[1], match[2]);
  }
  if (duplicates.size > 0) {
    throw new Error(
      `Duplicate header key(s) in the "/*" headers block: ${[...duplicates].join(", ")}`,
    );
  }
  return headers;
}

function readHeader(headers: Map<string, string>, name: string) {
  const value = headers.get(name);
  if (value === undefined) {
    throw new Error(`Missing "${name}" header in netlify.toml`);
  }
  return value;
}

type Redirect = {
  from?: string;
  to?: string;
  status?: number;
  force?: boolean;
};

const REDIRECTS_TABLE_START = /^\s*\[\[\s*redirects\s*\]\]/;
const REDIRECTS_SUBTABLE_START = /^\s*\[\s*redirects\s*\./;

function isRedirectsSubtableStart(line: string) {
  return REDIRECTS_SUBTABLE_START.test(line);
}

// Splits netlify.toml into the raw text of every [[redirects]] block, in file
// order. Each block runs from its `[[redirects]]` marker up to the next
// table that is NOT one of its own sub-tables, so Netlify's
// [redirects.headers] / [redirects.conditions] stay inside the block. Header
// matching tolerates whitespace inside the brackets, which TOML allows
// (`[[ redirects ]]`, `[ redirects.headers ]`).
function splitRedirectsBlocks(config: string): string[] {
  const lines = config.split("\n");
  const blocks: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!REDIRECTS_TABLE_START.test(lines[index])) {
      continue;
    }
    const rest = lines.slice(index + 1);
    const nextTable = rest.findIndex(
      (line) => ANY_TABLE_START.test(line) && !isRedirectsSubtableStart(line),
    );
    const end = nextTable === -1 ? rest.length : nextTable;
    blocks.push(rest.slice(0, end).join("\n"));
  }
  return blocks;
}

// In TOML, every key after a table header belongs to that table, so a
// `status = 301` written after `[redirects.headers]` is a header entry, not
// the redirect's own status (Netlify reads it the same way). The redirect's
// own keys are therefore only the lines before the block's first sub-table
// header; reading the whole block would also let a header named e.g. `from`
// or `force` shadow the real key.
function redirectOwnKeys(block: string) {
  const lines = block.split("\n");
  const firstSubtable = lines.findIndex((line) => ANY_TABLE_START.test(line));
  const end = firstSubtable === -1 ? lines.length : firstSubtable;
  return lines.slice(0, end).join("\n");
}

// Shared matcher behind all three typed readers below: anchors `key` to the
// start of a line (redirect keys are never nested in an inline table in this
// file, unlike the more permissive buildKeyAssignmentPattern above which has
// to account for inline tables and dotted keys elsewhere in the file) and
// captures whatever `valuePattern` says its value looks like. Returns the
// raw match (or null) rather than a single group, since the string reader
// below needs two alternative capture groups (double- vs single-quoted) while
// the number/boolean readers only ever need one.
function matchRedirectKey(block: string, key: string, valuePattern: string) {
  return block.match(
    new RegExp(`^\\s*${escapeForRegExp(key)}\\s*=\\s*${valuePattern}`, "m"),
  );
}

// TOML allows either a double-quoted basic string or a single-quoted literal
// string for the same value, and Netlify accepts both, so a `from = '/x'`
// written with single quotes must read the same as `from = "/x"` rather than
// silently coming back undefined (which would misdirect findRedirect's error
// toward "missing block" when the real cause is quote style).
function readRedirectStringValue(block: string, key: string) {
  const match = matchRedirectKey(block, key, `(?:"([^"]*)"|'([^']*)')`);
  return match?.[1] ?? match?.[2];
}

function readRedirectNumberValue(block: string, key: string) {
  const match = matchRedirectKey(block, key, "(\\d+)");
  return match ? Number(match[1]) : undefined;
}

function readRedirectBooleanValue(block: string, key: string) {
  const match = matchRedirectKey(block, key, "(true|false)");
  return match ? match[1] === "true" : undefined;
}

// Parses every [[redirects]] block in `config` into a plain object per
// block. A key missing from a block reads as `undefined` rather than
// throwing, so a caller can assert on exactly what's absent (see
// findRedirect below for the "must exist" case).
function parseRedirects(config: string): Redirect[] {
  return splitRedirectsBlocks(config).map((block) => {
    const ownKeys = redirectOwnKeys(block);
    return {
      from: readRedirectStringValue(ownKeys, "from"),
      to: readRedirectStringValue(ownKeys, "to"),
      status: readRedirectNumberValue(ownKeys, "status"),
      force: readRedirectBooleanValue(ownKeys, "force"),
    };
  });
}

// Finds the single redirect block whose `from` matches exactly, throwing
// with a message that names the missing path rather than letting a caller's
// assertion fail against `undefined` with no context. Also throws on more
// than one match: Array.find would silently return the first of any
// duplicates, letting a caller's per-field assertions pass or fail on
// whichever block happens to come first rather than catching the duplicate
// itself.
function findRedirect(redirects: Redirect[], from: string) {
  const matches = redirects.filter((entry) => entry.from === from);
  if (matches.length === 0) {
    throw new Error(
      `netlify.toml has no [[redirects]] block with from = "${from}"`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `netlify.toml has ${matches.length} [[redirects]] blocks with from = "${from}"`,
    );
  }
  return matches[0];
}

// Netlify applies the first redirect rule in the file that matches a
// request, so a literal `/*` catch-all placed anywhere ahead of the LAST of
// `paths` in the file — including between two of them, not just ahead of
// all of them — would silently intercept the request before a later,
// intended block ever runs. Returns every such catch-all block found, empty
// when none are ahead. Throws if any of `paths` isn't in `redirects` at
// all, rather than silently treating a missing path's -1 index as if it
// were the earliest position and narrowing (or inverting) the range this
// guards.
function findCatchAllsAhead(redirects: Redirect[], paths: string[]) {
  if (paths.length === 0) {
    throw new Error("findCatchAllsAhead needs at least one path to check");
  }
  const indexes = paths.map((path) =>
    redirects.findIndex((redirect) => redirect.from === path),
  );
  const missing = paths.filter((_path, index) => indexes[index] === -1);
  if (missing.length > 0) {
    throw new Error(
      `netlify.toml has no [[redirects]] block for: ${missing.join(", ")}`,
    );
  }
  const lastIndex = Math.max(...indexes);
  return redirects
    .slice(0, lastIndex)
    .filter((redirect) => redirect.from === "/*");
}

function parseDirectives(headerValue: string) {
  return headerValue
    .split(";")
    .map((directive) => directive.trim().toLowerCase());
}

function parseHstsMaxAge(headerValue: string) {
  const match = headerValue.match(/(?:^|;\s*)max-age\s*=\s*(\d+)/i);
  if (!match) {
    throw new Error(`HSTS header has no max-age directive: "${headerValue}"`);
  }
  return Number(match[1]);
}

// The exact source set each directive is allowed to carry. Asserted as an
// exact match (not a subset), so appending a rogue origin to any directive
// fails the suite, not just widening to a bare wildcard. Grounded in what the
// built site actually loads: self only (fonts are self-hosted via @fontsource,
// so no Google Fonts origins, and font-src falls back to default-src 'self') plus the Google Analytics and Sentry origins. The
// per-build sha256 hashes of the inline scripts and styles are filtered out
// before comparing (see withoutHashes); 'unsafe-inline' is never allowed.
const EXPECTED_CSP_SOURCES: Record<string, string[]> = {
  "default-src": ["'self'"],
  "base-uri": ["'self'"],
  "object-src": ["'none'"],
  "frame-ancestors": ["'none'"],
  "img-src": [
    "'self'",
    "https://www.googletagmanager.com",
    "https://www.google-analytics.com",
    "https://*.google-analytics.com",
    "https://*.analytics.google.com",
  ],
  "style-src": ["'self'"],
  "script-src": ["'self'", "https://www.googletagmanager.com"],
  "connect-src": [
    "'self'",
    "https://www.googletagmanager.com",
    "https://www.google-analytics.com",
    "https://*.google-analytics.com",
    "https://*.analytics.google.com",
    "https://www.google.com",
    SENTRY_INGEST_ORIGIN,
  ],
  "form-action": ["'self'"],
  "report-uri": [securityReportEndpoint("production")],
  "report-to": ["csp-endpoint"],
};

// Google Analytics routes gtag.js collection through region-scoped subdomains
// (region1.google-analytics.com, etc.), so its origins can only be expressed as
// wildcards. These are the two the package's analytics option adds, permitted here so
// the overly-broad guard below still fails on every OTHER wildcard (issue #28).
const ALLOWED_WILDCARD_SOURCES = new Set([
  "https://*.google-analytics.com",
  "https://*.analytics.google.com",
]);

// Fonts are self-hosted, so any Google Fonts origin is a dead allowlist entry.
// Matched by bare domain (not exact host) so a re-add via a subdomain, port, or
// wildcard variant also trips this guard (see issue #28).
const DROPPED_GOOGLE_FONTS_DOMAINS = ["gstatic.com", "googleapis.com"];

// Scheme-only allow-alls and eval that would silently defeat the policy. Any
// source containing "*" is caught separately as a wildcard. None are
// legitimate for this static site.
const OVERLY_BROAD_SOURCES = new Set([
  "http:",
  "https:",
  "data:",
  "blob:",
  "ws:",
  "wss:",
  "'unsafe-eval'",
]);

// Hashes and nonces are base64 and case-sensitive; every other CSP token
// (keywords, schemes, hosts) is case-insensitive to the browser. Lowercasing a
// hash would let a hash no browser matches pass the suite, so preserve its case.
const CASE_SENSITIVE_SOURCE = /^'(?:sha(?:256|384|512)|nonce)-/i;

function normalizeSource(source: string) {
  if (CASE_SENSITIVE_SOURCE.test(source)) {
    return source;
  }
  return source.toLowerCase();
}

// A browser enforces the FIRST occurrence of a duplicated directive and ignores
// the rest, so a duplicate makes the header document a policy it does not have.
// Parse first-wins to match the browser, but surface duplicates so the suite
// fails loud instead of silently trusting a misconfigured file.
function parseCsp(headerValue: string) {
  const directives = new Map<string, string[]>();
  const duplicates: string[] = [];
  for (const directive of headerValue.split(";")) {
    const tokens = directive.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      continue;
    }
    const name = tokens[0].toLowerCase();
    if (directives.has(name)) {
      duplicates.push(name);
      continue;
    }
    directives.set(name, tokens.slice(1).map(normalizeSource));
  }
  return { directives, duplicates };
}

const HASH_SOURCE = /^'sha(?:256|384|512)-/i;

function isHashSource(source: string) {
  return HASH_SOURCE.test(source);
}

function withoutHashes(sources: string[]) {
  return sources.filter((source) => !isHashSource(source));
}

function isOverlyBroadSource(source: string) {
  if (source.includes("*")) {
    return !ALLOWED_WILDCARD_SOURCES.has(source);
  }
  return OVERLY_BROAD_SOURCES.has(source);
}

const headers = parseHeaders(NETLIFY_CONFIG);
const generatedHeaders = new Map(
  Object.entries(readGlobalHeaders(await generateFixtureHeaders())),
);
const cspHeaderValue = readHeader(generatedHeaders, "Content-Security-Policy");
const { directives: cspDirectives, duplicates: cspDuplicates } =
  parseCsp(cspHeaderValue);
const redirects = parseRedirects(NETLIFY_CONFIG);

// countKeyDefinitions/lineHasKeyAssignment back every key-assignment guard in
// this file (the build-only command/publish check, the NODE_VERSION pin
// check, and the Cache-Control override check). These are their shared,
// format-level tests; each guard's own describe block additionally exercises
// the fixture that guard specifically cares about.
describe("shared key-assignment guard helper", () => {
  it("counts a bare top-level assignment", () => {
    expect(countKeyDefinitions('command = "a"', "command")).toBe(1);
  });

  it("counts an assignment nested inside an inline table", () => {
    expect(countKeyDefinitions('foo = { command = "a" }', "command")).toBe(1);
  });

  it("ignores a fully commented-out line", () => {
    expect(countKeyDefinitions('# command = "a"', "command")).toBe(0);
  });

  it("ignores a key assignment that only appears in a trailing comment", () => {
    expect(
      countKeyDefinitions('publish = "dist" # command = "sneaky"', "command"),
    ).toBe(0);
  });

  it("still counts a live assignment whose earlier value contains a #", () => {
    expect(
      countKeyDefinitions(
        'values = { X-Trace = "build#42", command = "a" }',
        "command",
      ),
    ).toBe(1);
  });

  it("matches a single-quoted key", () => {
    expect(countKeyDefinitions("'command' = \"a\"", "command")).toBe(1);
  });

  it("matches a double-quoted key", () => {
    expect(countKeyDefinitions('"command" = "a"', "command")).toBe(1);
  });

  it("matches a dotted key", () => {
    expect(
      countKeyDefinitions('build.environment.command = "a"', "command"),
    ).toBe(1);
  });

  // Exercises escapeForRegExp directly: without it, the `.` in this dotted
  // key would act as a regex wildcard and match the unrelated key below
  // (`buildXenvironment`, no literal dot) as if it were the real thing.
  it("treats a regex metacharacter in the key literally", () => {
    expect(
      countKeyDefinitions('buildXenvironment = "a"', "build.environment"),
    ).toBe(0);
    expect(
      countKeyDefinitions('build.environment = "a"', "build.environment"),
    ).toBe(1);
  });

  it("counts two assignments of the same key packed onto one line", () => {
    const config =
      'environment = { preview = { command = "a" }, branch = { command = "b" } }';
    expect(countKeyDefinitions(config, "command")).toBe(2);
  });

  it("is case-sensitive by default", () => {
    expect(countKeyDefinitions('COMMAND = "a"', "command")).toBe(0);
  });

  it("matches case-insensitively when requested", () => {
    expect(
      countKeyDefinitions('COMMAND = "a"', "command", {
        caseInsensitive: true,
      }),
    ).toBe(1);
  });

  // blankQuotedValues blanks the whole value, not just the character flush
  // against the opening quote, so key-shaped text anywhere inside a value —
  // not only right at its start — can't be mistaken for a real assignment.
  it("ignores a key-shaped substring flush against a value's opening quote", () => {
    expect(
      countKeyDefinitions('X-Custom = "command = sneaky"', "command"),
    ).toBe(0);
  });

  it("ignores a key-shaped substring in the middle of a value", () => {
    expect(
      countKeyDefinitions('X-Custom = "foo, command = bar"', "command"),
    ).toBe(0);
    expect(
      countKeyDefinitions(
        'X-Note = "see Cache-Control = none"',
        "Cache-Control",
        { caseInsensitive: true },
      ),
    ).toBe(0);
  });

  // A quoted *key* must still be recognized as live even though its value is
  // also quoted — blankQuotedValues only blanks the value half.
  it("still matches a quoted key whose value is also a quoted string", () => {
    expect(countKeyDefinitions('"command" = "a, b, c"', "command")).toBe(1);
  });
});

describe("netlify.toml security headers", () => {
  it.each(Object.entries(NETLIFY_TOML_HEADERS))(
    "serves %s with the expected value",
    (name, expectedValue) => {
      expect(readHeader(headers, name)).toBe(expectedValue);
    },
  );

  it("sets only the headers the build does not write", () => {
    expect([...headers.keys()].sort()).toEqual(
      Object.keys(NETLIFY_TOML_HEADERS).sort(),
    );
  });

  it.each(BUILD_OWNED_HEADER_NAMES)(
    "leaves %s to the build, so it is set in exactly one place",
    (name) => {
      expect(
        countKeyDefinitions(NETLIFY_CONFIG, name, { caseInsensitive: true }),
      ).toBe(0);
    },
  );
});

describe("hand-written public/_headers", () => {
  // The build appends the policy block to this file and the package refuses to
  // write a header the file already sets; this fails earlier, at test time.
  it.each(BUILD_OWNED_HEADER_NAMES)(
    "does not set %s for every path",
    (name) => {
      const handWritten = readFileSync(HAND_WRITTEN_HEADERS_PATH, "utf8");
      expect(readGlobalHeaders(handWritten)).not.toHaveProperty(name);
    },
  );
});

describe("generated security headers", () => {
  it.each(Object.entries(GENERATED_STATIC_HEADERS))(
    "serves %s with the expected value",
    (name, expectedValue) => {
      expect(readHeader(generatedHeaders, name)).toBe(expectedValue);
    },
  );

  it.each(DENIED_PERMISSIONS)(
    "denies %s in Permissions-Policy for every origin",
    (feature) => {
      const entries = readHeader(generatedHeaders, "Permissions-Policy")
        .split(",")
        .map((entry) => entry.trim());
      expect(entries).toContain(`${feature}=()`);
    },
  );

  it("does not send the removed interest-cohort token", () => {
    expect(readHeader(generatedHeaders, "Permissions-Policy")).not.toContain(
      "interest-cohort",
    );
  });

  it("sends an HSTS max-age of at least one year", () => {
    const maxAge = parseHstsMaxAge(
      readHeader(generatedHeaders, "Strict-Transport-Security"),
    );
    expect(maxAge).toBeGreaterThanOrEqual(HSTS_MIN_MAX_AGE_SECONDS);
  });

  it("extends HSTS to all subdomains", () => {
    const directives = parseDirectives(
      readHeader(generatedHeaders, "Strict-Transport-Security"),
    );
    expect(directives).toContain("includesubdomains");
  });
});

describe("global headers table scoping", () => {
  it("ignores a same-named key in a more specific [[headers]] block", () => {
    const config = [
      "[[headers]]",
      '  for = "/*"',
      "  [headers.values]",
      '    X-Frame-Options = "DENY"',
      "",
      "[[headers]]",
      '  for = "/assets/*"',
      "  [headers.values]",
      '    X-Frame-Options = "SAMEORIGIN"',
    ].join("\n");
    expect(readHeader(parseHeaders(config), "X-Frame-Options")).toBe("DENY");
  });

  it("throws on a duplicate key within the /* block itself", () => {
    const config = [
      "[[headers]]",
      '  for = "/*"',
      "  [headers.values]",
      '    X-Frame-Options = "DENY"',
      '    X-Frame-Options = "SAMEORIGIN"',
    ].join("\n");
    expect(() => parseHeaders(config)).toThrow(/Duplicate header key/);
  });

  it("does not read keys from an unrelated single-bracket table after the block", () => {
    const config = [
      "[[headers]]",
      '  for = "/*"',
      "  [headers.values]",
      '    X-Frame-Options = "DENY"',
      "",
      "[build.environment]",
      '    NODE_VERSION = "20"',
    ].join("\n");
    expect(() => readHeader(parseHeaders(config), "NODE_VERSION")).toThrow(
      /Missing "NODE_VERSION" header/,
    );
  });

  it('throws when for = "/*" appears outside a [[headers]] table', () => {
    const config = ["[build]", '  for = "/*"'].join("\n");
    expect(() => parseHeaders(config)).toThrow(
      /outside of a \[\[headers\]\] table/,
    );
  });

  it('throws when no [[headers]] block for "/*" exists at all', () => {
    const config = ["[build]", '  publish = "dist"'].join("\n");
    expect(() => parseHeaders(config)).toThrow(
      /no \[\[headers\]\] block for "\/\*"/,
    );
  });

  it("throws when the /* block has no [headers.values] table of its own, even if a later block has one", () => {
    const config = [
      "[[headers]]",
      '  for = "/*"',
      "",
      "[[headers]]",
      '  for = "/assets/*"',
      "  [headers.values]",
      '    X-Frame-Options = "SAMEORIGIN"',
    ].join("\n");
    expect(() => parseHeaders(config)).toThrow(/no \[headers\.values\] table/);
  });
});

describe("Node version source of truth", () => {
  it("does not hardcode NODE_VERSION in netlify.toml", () => {
    const pinLine = findNodeVersionPinLine();
    expect(
      pinLine,
      `netlify.toml:${pinLine} pins NODE_VERSION; delete it and let Netlify read .nvmrc`,
    ).toBeUndefined();
  });

  it("pins the expected exact Node version in .nvmrc for Netlify to auto-read", () => {
    expect(existsSync(NVMRC_PATH)).toBe(true);
    const nvmrc = readFileSync(NVMRC_PATH, "utf8").trim();
    expect(nvmrc).toMatch(EXACT_NODE_VERSION);
    expect(readNodeMajor(nvmrc)).toBe(EXPECTED_NODE_MAJOR);
  });

  it("keeps .nvmrc the only Node version file", () => {
    expect(existsSync(NODE_VERSION_FILE_PATH)).toBe(false);
    const toolVersions = existsSync(TOOL_VERSIONS_PATH)
      ? readFileSync(TOOL_VERSIONS_PATH, "utf8")
      : "";
    expect(TOOL_VERSIONS_NODE.test(toolVersions)).toBe(false);
  });

  // lineHasKeyAssignment is the same helper findNodeVersionPinLine runs over
  // every line of the live netlify.toml; these fixtures exercise the TOML
  // forms a NODE_VERSION pin could hide in that the guard must not miss.
  it("detects a pin nested inside an inline table", () => {
    expect(
      lineHasKeyAssignment(
        'environment = { NODE_VERSION = "18" }',
        "NODE_VERSION",
      ),
    ).toBe(true);
  });

  it("detects a single-quoted key pin", () => {
    expect(
      lineHasKeyAssignment("'NODE_VERSION' = \"18\"", "NODE_VERSION"),
    ).toBe(true);
  });

  it("detects a double-quoted key pin", () => {
    expect(lineHasKeyAssignment('"NODE_VERSION" = "18"', "NODE_VERSION")).toBe(
      true,
    );
  });

  it("does not flag a comment-only mention of NODE_VERSION", () => {
    expect(lineHasKeyAssignment('# NODE_VERSION = "18"', "NODE_VERSION")).toBe(
      false,
    );
  });

  it("still flags a live pin whose value happens to contain a #", () => {
    expect(
      lineHasKeyAssignment(
        'NODE_VERSION = "18" # pinned, see #42',
        "NODE_VERSION",
      ),
    ).toBe(true);
  });
});

describe("Netlify build compiles the site once", () => {
  const buildCommand = readBuildTableValue("command");
  const publishDir = readBuildTableValue("publish");
  const reuseAssignment = `${SMOKE_BUILD_REUSE_DIR_ENV}=${publishDir}`;

  it("invokes the build script exactly once", () => {
    expect(buildCommand.match(BUILD_SCRIPT_PATTERN) ?? []).toHaveLength(1);
  });

  it("never compiles the site outside the build script", () => {
    expect(buildCommand).not.toContain(DIRECT_COMPILE_INVOCATION);
  });

  it("runs the smoke suite after the single build so reuse has an artifact", () => {
    const buildIndex = buildCommand.indexOf(BUILD_SCRIPT_INVOCATION);
    const suiteIndex = buildCommand.indexOf(TEST_SCRIPT_INVOCATION);
    expect(suiteIndex).toBeGreaterThan(buildIndex);
  });

  it("binds the reuse flag to the smoke suite, not the build", () => {
    const buildIndex = buildCommand.indexOf(BUILD_SCRIPT_INVOCATION);
    expect(buildCommand.indexOf(reuseAssignment)).toBeGreaterThan(buildIndex);
  });

  // A [context.*] table's `command` overrides [build].command on Netlify, so a
  // double-build hidden there would run in production while the [build] slice
  // still looks clean. `publish` lives only in [build]; `command` is allowed in
  // [context.production] too, where the next describe block pins its shape.
  it("defines publish only in the [build] table", () => {
    const occurrences = countKeyDefinitions(NETLIFY_CONFIG, "publish");
    const inBuild = countKeyDefinitions(BUILD_TABLE, "publish");
    expect(occurrences).toBe(inBuild);
  });

  it("defines command only in the [build] and [context.production] tables", () => {
    const occurrences = countKeyDefinitions(NETLIFY_CONFIG, "command");
    const inBuild = countKeyDefinitions(BUILD_TABLE, "command");
    const inProduction = countKeyDefinitions(PRODUCTION_TABLE, "command");
    expect(occurrences).toBe(inBuild + inProduction);
  });

  // A `command`/`publish` override doesn't need its own top-level line to
  // take effect — a valid TOML inline table hides it just as effectively, so
  // countKeyDefinitions must walk into inline tables rather than only
  // matching a line that starts with the key.
  it.each(["command", "publish"])(
    "counts %s even when hidden inside an inline table outside [build]",
    (key) => {
      const config = [
        "[build]",
        `  ${key} = "legit"`,
        "",
        "[context.production]",
        `  environment = { ${key} = "sneaky override" }`,
      ].join("\n");
      expect(countKeyDefinitions(config, key)).toBe(2);
    },
  );
});

describe("Netlify production build decrypts .env.production", () => {
  const reuseAssignment = `${SMOKE_BUILD_REUSE_DIR_ENV}=${readBuildTableValue("publish")}`;
  const productionCommand =
    PRODUCTION_TABLE.match(/^\s*command\s*=\s*"([^"]*)"/m)?.[1] ?? "";

  it("builds through build:production, never the plain build", () => {
    expect(productionCommand).toContain("npm run build:production");
    expect(productionCommand.match(BUILD_SCRIPT_PATTERN) ?? []).toHaveLength(0);
  });

  it("builds exactly once", () => {
    const productionBuilds =
      productionCommand.match(/npm run build:production(?![\w:-])/g) ?? [];
    expect(productionBuilds).toHaveLength(1);
  });

  it("gates the smoke suite on the build with && and binds the reuse flag to it", () => {
    const buildThenSuite = new RegExp(
      `npm run build:production\\s*&&\\s*${escapeForRegExp(reuseAssignment)}\\s+${escapeForRegExp(TEST_SCRIPT_INVOCATION)}`,
    );
    expect(productionCommand).toMatch(buildThenSuite);
  });

  it("keeps build:production out of every table except production", () => {
    expect(NETLIFY_CONFIG.replace(PRODUCTION_TABLE, "")).not.toContain(
      "build:production",
    );
  });
});

describe("Content-Security-Policy", () => {
  it("declares no duplicate directives", () => {
    expect(cspDuplicates).toEqual([]);
  });

  it.each(DROPPED_GOOGLE_FONTS_DOMAINS)(
    "no longer allowlists any %s origin now that fonts are self-hosted",
    (domain) => {
      expect(cspHeaderValue).not.toContain(domain);
    },
  );

  it("never allows 'unsafe-inline' or 'unsafe-eval'", () => {
    expect(cspHeaderValue).not.toContain("unsafe-inline");
    expect(cspHeaderValue).not.toContain("unsafe-eval");
  });

  it.each(["script-src", "style-src"])(
    "hashes the inline content allowed by %s",
    (directive) => {
      const hashes = (cspDirectives.get(directive) ?? []).filter(isHashSource);
      expect(hashes).toHaveLength(1);
    },
  );

  it("declares exactly the expected directives", () => {
    expect([...cspDirectives.keys()].sort()).toEqual(
      Object.keys(EXPECTED_CSP_SOURCES).sort(),
    );
  });

  it.each(Object.entries(EXPECTED_CSP_SOURCES))(
    "scopes %s to exactly its expected sources",
    (directive, expectedSources) => {
      const sources = withoutHashes(cspDirectives.get(directive) ?? []);
      expect([...sources].sort()).toEqual([...expectedSources].sort());
    },
  );

  // Guards the expectation table itself: exact-match already pins the live
  // header to this table, so an overly broad source can only slip in by someone
  // relaxing the table. This is the check that catches that.
  it("keeps the expected source table free of overly broad sources", () => {
    const broad = Object.entries(EXPECTED_CSP_SOURCES).flatMap(
      ([directive, sources]) =>
        sources
          .filter(isOverlyBroadSource)
          .map((source) => `${directive}: ${source}`),
    );
    expect(broad).toEqual([]);
  });
});

describe("shipped immutable asset caching", () => {
  // netlify.toml and _headers are merged, and for a header both set on
  // overlapping paths netlify.toml wins. A Cache-Control added to its /*
  // block would silently override the /assets/* immutable rule declared in
  // _headers (see build-html.test.ts for the build-verified half of this
  // invariant: that every shipped /assets/ file is content-hashed and that
  // _headers actually carries the rule). Uses the shared key-assignment
  // helper so a comment mentioning Cache-Control — whole-line or trailing —
  // can't false-trigger the guard, but a real assignment in any TOML form
  // (bare, quoted, dotted, or nested in an inline table) still fails it,
  // forcing a deliberate review of the _headers/netlify.toml interaction.
  // Case-insensitive: TOML keys are case-sensitive but HTTP applies header
  // names case-insensitively, so `cache-control` or `CACHE-CONTROL` would
  // create the same override hazard a case-sensitive match would miss (see
  // issue #111 and the identical reasoning for X-Robots-Tag below).
  //
  // This is a static check of netlify.toml alone, so unlike the build-html.test.ts
  // checks it references, it runs without paying for a VitePress build.
  it("does not let netlify.toml override the immutable asset cache", () => {
    expect(
      countKeyDefinitions(NETLIFY_CONFIG, "Cache-Control", {
        caseInsensitive: true,
      }),
    ).toBe(0);
  });

  // Issue #111: Netlify (and HTTP generally) applies header names
  // case-insensitively, so a lowercase key is exactly as live a hazard as the
  // canonical casing.
  it("catches a lowercase cache-control override", () => {
    expect(
      countKeyDefinitions(
        'cache-control = "public, max-age=1"',
        "Cache-Control",
        {
          caseInsensitive: true,
        },
      ),
    ).toBe(1);
  });

  // A Cache-Control override doesn't have to be its own top-level line — a
  // valid TOML inline table hides it just as effectively.
  it("catches a Cache-Control override nested inside an inline table", () => {
    const config =
      '[headers.values]\nvalues = { Cache-Control = "public, max-age=1" }';
    expect(
      countKeyDefinitions(config, "Cache-Control", { caseInsensitive: true }),
    ).toBe(1);
  });
});

describe("unhashed /images asset caching", () => {
  const SECONDS_PER_DAY = 86_400;
  const IMAGES_MAX_AGE_SECONDS = SECONDS_PER_DAY;
  const IMAGES_STALE_WHILE_REVALIDATE_SECONDS = 7 * SECONDS_PER_DAY;

  // Returns the indented header lines under a path rule in _headers, so the
  // assertions read one block rather than the whole file.
  function readHeaderBlock(headersText: string, path: string) {
    const lines = headersText.split("\n");
    const start = lines.findIndex((line) => line.trim() === path);
    if (start === -1) {
      throw new Error(`public/_headers has no ${path} block`);
    }
    const following = lines.slice(start + 1);
    const blockEnd = following.findIndex((line) => !/^\s+\S/.test(line));
    const block = blockEnd === -1 ? following : following.slice(0, blockEnd);
    return block
      .map((line) => line.trim())
      .filter((line) => !line.startsWith("#"));
  }

  const IMAGES_PATH = "/images/*";
  let imagesBlock: string[] = [];

  // Read lazily so a missing rule fails only this suite, not the whole file.
  beforeAll(() => {
    const handWrittenHeaders = readFileSync(HAND_WRITTEN_HEADERS_PATH, "utf8");
    imagesBlock = readHeaderBlock(handWrittenHeaders, IMAGES_PATH);
  });

  // The URLs are not content-hashed, so the value must never be immutable;
  // the exact-line match plus the sole-header check below pins that.
  it("gives /images/* a moderate max-age with stale-while-revalidate", () => {
    expect(imagesBlock).toContain(
      `Cache-Control: public, max-age=${IMAGES_MAX_AGE_SECONDS}, stale-while-revalidate=${IMAGES_STALE_WHILE_REVALIDATE_SECONDS}`,
    );
  });

  // The rule must only add Cache-Control; security headers (CSP, HSTS, ...)
  // come from other blocks that Netlify merges, so overriding them here
  // would drop them for these files.
  it("sets nothing but Cache-Control in the /images/* block", () => {
    const names = imagesBlock.map((line) => line.split(":")[0].toLowerCase());
    expect(names).toEqual(["cache-control"]);
  });

  it("fails the block reader when the rule is missing", () => {
    expect(() => readHeaderBlock("/assets/*\n  X: y", IMAGES_PATH)).toThrow(
      "public/_headers has no /images/* block",
    );
  });

  it("ignores indented comment lines inside a block", () => {
    expect(readHeaderBlock("/images/*\n  # note\n  A: b", IMAGES_PATH)).toEqual(
      ["A: b"],
    );
  });

  it("reads a block that runs to the end of the file", () => {
    expect(readHeaderBlock("/images/*\n  A: b", IMAGES_PATH)).toEqual(["A: b"]);
  });

  it("ends a block at the blank line before the next rule", () => {
    expect(
      readHeaderBlock("/images/*\n  A: b\n\n/x\n  C: d", IMAGES_PATH),
    ).toEqual(["A: b"]);
  });
});

// The header writer (.vitepress/csp) already fails loud if the build-time
// noindex line collides with a *hand-written* header (see
// writeSiteHeaders.test.ts), but that check only sees what's in the publish
// dir's _headers at build time. Neither source file it's built
// from — netlify.toml's global /* block, or the public/_headers VitePress
// copies in verbatim — is covered by that runtime check, so both need a
// static guard instead. Both checks are static reads of repo files, so — like
// "shipped immutable asset caching" above — they run without paying for a
// VitePress build (see build-html.test.ts, where these guards previously lived
// gated behind the 120s build suite).
describe("noindex header ownership", () => {
  // netlify.toml and _headers are merged, and for a header both set on
  // overlapping paths netlify.toml wins. A hand-added X-Robots-Tag there would
  // silently win over (or, on preview contexts, mask) the noindex header
  // generated into _headers (see .vitepress/robots), with every _headers
  // assertion still passing. Uses the shared key-assignment helper — the
  // same one the Cache-Control and NODE_VERSION guards use above — so a
  // bare, quoted, dotted, or inline-table assignment, in any case, is caught
  // the same way everywhere in this file instead of via its own ad hoc regex.
  it("does not let netlify.toml declare its own X-Robots-Tag", () => {
    expect(
      countKeyDefinitions(NETLIFY_CONFIG, "X-Robots-Tag", {
        caseInsensitive: true,
      }),
    ).toBe(0);
  });

  // public/_headers is the hand-written file the header writer treats as
  // pre-existing content and appends to —
  // an X-Robots-Tag added here, e.g. alongside the /assets/* rule, ships
  // unconditionally on every context, including production, with no build
  // failure and no _headers assertion noticing.
  it("does not let public/_headers declare its own X-Robots-Tag", () => {
    const handWrittenHeaders = readFileSync(HAND_WRITTEN_HEADERS_PATH, "utf8");
    expect(handWrittenHeaders).not.toMatch(/^\s*X-Robots-Tag\s*:/im);
  });
});

// Builds the text of one [[redirects]] block for the fixtures below — the
// same "[[redirects]]" + from/to (+ optional extra lines) shape otherwise
// repeats across nearly every fixture in this describe block and in
// findCatchAllsAhead's below.
function redirectBlock(from: string, to: string, extraLines: string[] = []) {
  return [
    "[[redirects]]",
    `  from = "${from}"`,
    `  to = "${to}"`,
    ...extraLines,
  ].join("\n");
}

describe("parseRedirects block splitting", () => {
  it("stops a block at the next [[redirects]] table", () => {
    const config = [
      redirectBlock("/a", "https://a.example"),
      redirectBlock("/b", "https://b.example"),
    ].join("\n\n");
    const blocks = parseRedirects(config);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].from).toBe("/a");
    expect(blocks[1].from).toBe("/b");
  });

  it("stops a block at an unrelated table, not just another [[redirects]]", () => {
    const config = [
      redirectBlock("/a", "https://a.example"),
      '[[headers]]\n  for = "/*"',
    ].join("\n\n");
    const [redirect] = parseRedirects(config);
    expect(redirect.from).toBe("/a");
    expect(redirect.to).toBe("https://a.example");
  });

  it.each([
    "[redirects.headers]",
    "[redirects.conditions]",
    "[ redirects .headers ]",
  ])(
    "keeps the block together across a %s sub-table and still reads the next [[redirects]]",
    (subtable) => {
      const config = [
        redirectBlock("/a", "https://a.example", [
          "  status = 301",
          "  force = true",
          "",
          `  ${subtable}`,
          '    Country = ["US"]',
        ]),
        redirectBlock("/b", "https://b.example", ["  status = 200"]),
      ].join("\n\n");
      const blocks = splitRedirectsBlocks(config);
      expect(blocks).toHaveLength(2);
      expect(blocks[0]).toContain(subtable);
      expect(blocks[0]).toContain("Country");
      expect(blocks[1]).not.toContain("Country");
      const redirects = parseRedirects(config);
      expect(redirects).toHaveLength(2);
      const [first, second] = redirects;
      expect(first).toEqual({
        from: "/a",
        to: "https://a.example",
        status: 301,
        force: true,
      });
      expect(second.from).toBe("/b");
      expect(second.status).toBe(200);
    },
  );

  it("keeps a block together across both sub-tables in one block", () => {
    const config = [
      redirectBlock("/a", "https://a.example", [
        "  status = 301",
        "  [redirects.headers]",
        '    X-Test = "1"',
        "  [redirects.conditions]",
        '    Country = ["US"]',
      ]),
      redirectBlock("/b", "https://b.example"),
    ].join("\n\n");
    const blocks = splitRedirectsBlocks(config);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toContain("X-Test");
    expect(blocks[0]).toContain("Country");
    expect(blocks[0]).not.toContain('"/b"');
    expect(parseRedirects(config)[0].status).toBe(301);
  });

  // TOML semantics: keys after a sub-table header belong to the sub-table,
  // so they must not be attributed to the redirect itself.
  it("does not attribute keys written after a sub-table to the redirect", () => {
    const config = redirectBlock("/a", "https://a.example", [
      "  [redirects.headers]",
      "    status = 999",
      "    force = true",
    ]);
    const [redirect] = parseRedirects(config);
    expect(redirect.status).toBeUndefined();
    expect(redirect.force).toBeUndefined();
  });

  it("ends the block at an unrelated table following a sub-table", () => {
    const config = [
      redirectBlock("/a", "https://a.example", [
        "  [redirects.headers]",
        '    X-Test = "1"',
      ]),
      '[[headers]]\n  for = "/*"',
    ].join("\n\n");
    const blocks = splitRedirectsBlocks(config);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("X-Test");
    expect(blocks[0]).not.toContain('for = "/*"');
  });

  it("tolerates whitespace inside table headers", () => {
    const config = [
      "[[ redirects ]]",
      '  from = "/a"',
      "  status = 301",
      "  [ redirects.headers ]",
      '    X-Test = "1"',
      "[[ redirects ]]",
      '  from = "/b"',
    ].join("\n");
    const redirects = parseRedirects(config);
    expect(redirects).toHaveLength(2);
    expect(splitRedirectsBlocks(config)[0]).not.toContain('"/b"');
    expect(redirects[0].from).toBe("/a");
    expect(redirects[0].status).toBe(301);
    expect(redirects[1].from).toBe("/b");
  });

  // TOML allows a value to be a single-quoted literal string as an
  // alternative to a double-quoted basic string; Netlify accepts either, so
  // a `from`/`to` written with single quotes must parse the same as one
  // written with double quotes rather than reading as undefined. Written out
  // by hand rather than via redirectBlock, since the quote style is exactly
  // what this fixture is testing.
  it("reads a single-quoted string value the same as a double-quoted one", () => {
    const config = ["[[redirects]]", "  from = '/a'", "  to = '/b'"].join("\n");
    const [redirect] = parseRedirects(config);
    expect(redirect.from).toBe("/a");
    expect(redirect.to).toBe("/b");
  });

  it("reads status as a number and force as a boolean, not strings", () => {
    const config = redirectBlock("/a", "https://a.example", [
      "  status = 200",
      "  force = true",
    ]);
    const [redirect] = parseRedirects(config);
    expect(redirect.status).toBe(200);
    expect(redirect.force).toBe(true);
  });

  // Written out by hand rather than via redirectBlock, since the missing
  // `to`/`status`/`force` keys are exactly what this fixture is testing.
  it("reads an absent key as undefined rather than throwing", () => {
    const config = ["[[redirects]]", '  from = "/a"'].join("\n");
    const [redirect] = parseRedirects(config);
    expect(redirect.to).toBeUndefined();
    expect(redirect.status).toBeUndefined();
    expect(redirect.force).toBeUndefined();
  });

  it("throws findRedirect with the missing path when no block matches", () => {
    expect(() => findRedirect(parseRedirects(""), "/dashboard")).toThrow(
      /no \[\[redirects\]\] block with from = "\/dashboard"/,
    );
  });

  // Array.find would silently return the first of two same-`from` blocks,
  // hiding a duplicate (and whichever one's fields are wrong) behind
  // whichever happens to come first in the file.
  it("throws findRedirect when more than one block shares the same from", () => {
    const config = [
      redirectBlock("/a", "https://a.example"),
      redirectBlock("/a", "https://a-duplicate.example"),
    ].join("\n\n");
    expect(() => findRedirect(parseRedirects(config), "/a")).toThrow(
      /has 2 \[\[redirects\]\] blocks with from = "\/a"/,
    );
  });
});

describe("findCatchAllsAhead", () => {
  it("flags a catch-all placed before both target paths", () => {
    const config = [
      redirectBlock("/*", "/index.html"),
      redirectBlock("/a", "https://a.example"),
      redirectBlock("/b", "https://b.example"),
    ].join("\n\n");
    expect(findCatchAllsAhead(parseRedirects(config), ["/a", "/b"])).toEqual([
      expect.objectContaining({ from: "/*" }),
    ]);
  });

  // The case the "ahead of both" check alone would miss: a catch-all
  // sitting between the two target blocks still shadows the later one.
  it("flags a catch-all placed between the two target paths", () => {
    const config = [
      redirectBlock("/a", "https://a.example"),
      redirectBlock("/*", "/index.html"),
      redirectBlock("/b", "https://b.example"),
    ].join("\n\n");
    expect(findCatchAllsAhead(parseRedirects(config), ["/a", "/b"])).toEqual([
      expect.objectContaining({ from: "/*" }),
    ]);
  });

  it("returns an empty array when the catch-all comes after both target paths", () => {
    const config = [
      redirectBlock("/a", "https://a.example"),
      redirectBlock("/b", "https://b.example"),
      redirectBlock("/*", "/index.html"),
    ].join("\n\n");
    expect(findCatchAllsAhead(parseRedirects(config), ["/a", "/b"])).toEqual(
      [],
    );
  });

  it("throws when one of the target paths has no matching block", () => {
    const config = ["[[redirects]]", '  from = "/a"'].join("\n");
    expect(() =>
      findCatchAllsAhead(parseRedirects(config), ["/a", "/b"]),
    ).toThrow(/no \[\[redirects\]\] block for: \/b/);
  });

  // Math.max(...[]) is -Infinity, which would make the slice below run over
  // the whole array and report "nothing ahead" without having checked
  // anything — the same silent vacuous pass the missing-path guard above
  // exists to prevent, just via an empty list instead of a wrong one.
  it("throws when given no target paths to check", () => {
    const config = redirectBlock("/*", "/index.html");
    expect(() => findCatchAllsAhead(parseRedirects(config), [])).toThrow(
      /at least one path/,
    );
  });
});

// Issue #152: the two [[redirects]] blocks sending /dashboard and
// /dashboard/* to the separately-deployed dashboard app had zero test
// coverage, so an edit that broke either block (wrong destination, wrong
// status, or a dropped `force`) could ship with no CI signal — silently
// turning the redirect into a broken link.
describe("dashboard redirects", () => {
  const DASHBOARD_APP_ORIGIN = "https://dashboard.neonpixels.dev";
  const DASHBOARD_PATH = "/dashboard";
  const DASHBOARD_SPLAT_PATH = "/dashboard/*";
  // A permanent redirect to the dashboard's own domain, not a 200 proxy
  // that would keep serving it from this origin.
  const REDIRECT_STATUS = 301;

  it("redirects /dashboard to the dashboard app's root", () => {
    const redirect = findRedirect(redirects, DASHBOARD_PATH);
    expect(redirect.to).toBe(DASHBOARD_APP_ORIGIN);
    expect(redirect.status).toBe(REDIRECT_STATUS);
    expect(redirect.force).toBe(true);
  });

  it("redirects /dashboard/* to the dashboard app, forwarding the splat", () => {
    const redirect = findRedirect(redirects, DASHBOARD_SPLAT_PATH);
    expect(redirect.to).toBe(`${DASHBOARD_APP_ORIGIN}/:splat`);
    expect(redirect.status).toBe(REDIRECT_STATUS);
    expect(redirect.force).toBe(true);
  });

  // Netlify applies the first redirect rule that matches a request, so a
  // literal `/*` catch-all block added anywhere before either dashboard
  // block — including between the two, not just ahead of both — would
  // silently shadow it: every assertion above would still pass, since they
  // only check each block's own fields, not whether an earlier, broader rule
  // intercepts the request first. That's the same "ships with no CI signal"
  // failure issue #152 describes, just via rule order instead of a broken
  // field. Scoped to the literal string "/*" only — a placeholder segment
  // (e.g. `from = "/:page"`) ahead of /dashboard could shadow it too, but
  // detecting that generally needs Netlify's actual segment-matching rules,
  // which is out of scope here (see the PR's follow-up suggestions).
  it("has no catch-all redirect ahead of either dashboard block in the file", () => {
    expect(
      findCatchAllsAhead(redirects, [DASHBOARD_PATH, DASHBOARD_SPLAT_PATH]),
    ).toEqual([]);
  });
});

describe("legacy neonpixels.io domain redirects", () => {
  const CANONICAL_SPLAT_TARGET = "https://neonpixels.dev/:splat";
  const LEGACY_DOMAIN_PATHS = [
    "https://neonpixels.io/*",
    "https://www.neonpixels.io/*",
  ];
  const REDIRECT_STATUS = 301;

  it.each(LEGACY_DOMAIN_PATHS)(
    "permanently redirects %s to neonpixels.dev, forwarding the splat",
    (from) => {
      const redirect = findRedirect(redirects, from);
      expect(redirect.to).toBe(CANONICAL_SPLAT_TARGET);
      expect(redirect.status).toBe(REDIRECT_STATUS);
      expect(redirect.force).toBe(true);
    },
  );

  // Netlify applies the first matching rule, so a path-only rule listed
  // ahead of these (e.g. /dashboard/*) would catch an .io request first and
  // keep the visitor on the legacy domain.
  it("lists the domain redirects before every path-only rule", () => {
    const lastDomainIndex = Math.max(
      ...LEGACY_DOMAIN_PATHS.map((path) =>
        redirects.findIndex((redirect) => redirect.from === path),
      ),
    );
    const pathRulesAhead = redirects
      .slice(0, lastDomainIndex)
      .filter((redirect) => redirect.from?.startsWith("/"));
    expect(pathRulesAhead).toEqual([]);
  });
});

// Issue #149: ConsentBanner.vue links to the extensionless /privacy URL, which
// only resolves because this file rewrites it to the real privacy.html
// VitePress builds. Nothing else in this suite reads [[redirects]], so a
// dropped or mis-typed rule here would break that link with every other
// static guard still green. Built on the shared parseRedirects/findRedirect
// helpers above (the same ones the dashboard redirect tests above use) rather
// than a second bespoke parser — that shared implementation already tolerates
// a trailing inline TOML comment (matchRedirectKey doesn't anchor to the end
// of the line), so this suite only needs to assert that behavior, not
// reimplement it.
describe("privacy policy redirect", () => {
  const PRIVACY_PATH = "/privacy";
  // status 200 rewrites in place; a 3xx would visibly bounce the URL bar
  // to /privacy.html instead of keeping the clean /privacy the consent
  // banner links to.
  const REWRITE_STATUS = 200;

  it("rewrites the extensionless /privacy URL to the built privacy.html", () => {
    const privacyRedirect = findRedirect(redirects, PRIVACY_PATH);
    expect(privacyRedirect.to).toBe("/privacy.html");
    expect(privacyRedirect.status).toBe(REWRITE_STATUS);
  });

  it("never redirects any path to itself (a self-loop)", () => {
    const selfLoops = redirects.filter(
      (redirect) => redirect.from === redirect.to,
    );
    expect(selfLoops).toEqual([]);
  });

  it("parses a redirect rule even with a trailing inline comment", () => {
    const withComment = `
[[redirects]]
  from = "/a" # legacy path
  to = "/b"
  status = 200 # rewrite, not a redirect
`;
    expect(parseRedirects(withComment)).toEqual([
      { from: "/a", to: "/b", status: 200 },
    ]);
  });
});
