// Read once at build time (see vite.define in config.ts). UTC, so the year does
// not depend on the timezone of the machine that builds the site.
export function resolveCopyrightYear(buildDate: Date): string {
  return String(buildDate.getUTCFullYear());
}
