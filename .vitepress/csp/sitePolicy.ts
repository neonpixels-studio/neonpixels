import { sentryReportEndpointFromDsn } from "@neon-pixels/security";
import type { WriteHeadersFileOptions } from "@neon-pixels/security/netlify";

import { SENTRY_DSN, SENTRY_INGEST_ORIGIN } from "../sentry-dsn";

// Google Analytics (gtag.js) origins follow Google's published CSP guidance
// (developers.google.com/tag-platform/security/guides/csp): gtag.js loads from
// googletagmanager.com, and GA4 sends collection beacons to region-scoped
// *.google-analytics.com / *.analytics.google.com subdomains, hence the
// wildcards. netlify.test.ts allowlists exactly these three wildcard domains;
// every other wildcard fails. GA4 also posts to www.google.com/g/collect, an
// exact origin allowed in connect-src only (the package's analytics option
// covers it, but the VitePress header writer does not expose that option). This
// grants only www.google.com; Google Signals / ads beacons (doubleclick, ccTLD
// hosts) are not covered and would need this policy revisited.
// @todo Use the @neon-pixels/security analytics option once the VitePress
// header writer exposes it, and remove GOOGLE_COLLECT_ORIGIN.
const GOOGLE_TAG_SCRIPT_ORIGIN = "https://www.googletagmanager.com";
const GOOGLE_ANALYTICS_IMAGE_ORIGINS = [
  "https://*.google-analytics.com",
  "https://*.googletagmanager.com",
];
const GOOGLE_COLLECT_ORIGIN = "https://www.google.com";
const GOOGLE_ANALYTICS_CONNECT_ORIGINS = [
  GOOGLE_COLLECT_ORIGIN,
  "https://*.google-analytics.com",
  "https://*.analytics.google.com",
  "https://*.googletagmanager.com",
];

// The package's default Permissions-Policy denies camera, microphone and
// geolocation; these are the rest of the features this site has always denied.
export const EXTRA_DENIED_FEATURES = [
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

type SiteDirectives = NonNullable<WriteHeadersFileOptions["directives"]>;

// Added to the package's first-party base policy (default-src 'self', object-src
// 'none', base-uri 'self', form-action 'self', frame-ancestors 'none'). Fonts are
// self-hosted, so font-src needs nothing beyond the default.
export const SITE_DIRECTIVES: SiteDirectives = {
  "img-src": ["'self'", ...GOOGLE_ANALYTICS_IMAGE_ORIGINS],
  "script-src": [GOOGLE_TAG_SCRIPT_ORIGIN],
  "connect-src": [
    "'self'",
    ...GOOGLE_ANALYTICS_CONNECT_ORIGINS,
    SENTRY_INGEST_ORIGIN,
  ],
};

// Violation reports go to the security endpoint of this site's Sentry project,
// derived from the DSN so the host, project id and key are written once.
// `environment` is Sentry's environment name for the build (production, preview
// or development), resolved from Netlify's CONTEXT in config.ts.
export function securityReportEndpoint(environment: string) {
  const endpoint = sentryReportEndpointFromDsn(SENTRY_DSN, { environment });
  if (endpoint === undefined) {
    throw new TypeError("SENTRY_DSN must be set to build the report endpoint.");
  }
  return endpoint;
}
