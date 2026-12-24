import { sentryReportEndpointFromDsn } from "@neon-pixels/security";
import type { WriteHeadersFileOptions } from "@neon-pixels/security/netlify";

import { SENTRY_DSN, SENTRY_INGEST_ORIGIN } from "../sentry-dsn";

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
// 'none', base-uri 'self', form-action 'self', frame-ancestors 'none'). Google
// Analytics sources are not listed here: writeSiteHeaders.ts turns on the
// package's `analytics` option. Fonts are self-hosted, so font-src needs nothing
// beyond the default.
export const SITE_DIRECTIVES: SiteDirectives = {
  "connect-src": ["'self'", SENTRY_INGEST_ORIGIN],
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
