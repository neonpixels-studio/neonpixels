import { sentryVitePlugin } from "@sentry/vite-plugin";

// Build-time half of Sentry error reporting (the browser half is
// theme/error-reporting.ts). Source maps are generated and uploaded only when
// all three variables below are set, whether from the encrypted .env.production
// (see `npm run build:production`) or the Netlify environment. Without them
// nothing is generated or uploaded.

type BuildEnvironment = Record<string, string | undefined>;
type ConfigEnvironment = { command?: string; isSsrBuild?: boolean };

export const UPLOAD_VARIABLES = [
  "SENTRY_AUTH_TOKEN",
  "SENTRY_ORG",
  "SENTRY_PROJECT",
] as const;
// The client build's output. Hidden source maps are uploaded, then deleted so
// they never deploy.
const SOURCE_MAP_FILES_GLOB = ".vitepress/dist/**/*.map";

export const UPLOAD_SKIPPED_MESSAGE = `Sentry source map upload skipped: ${UPLOAD_VARIABLES.join(", ")} are not all set.`;

export function shouldUploadSourceMaps(environment: BuildEnvironment) {
  return UPLOAD_VARIABLES.every((name) => Boolean(environment[name]));
}

// "hidden" emits maps for the upload without a sourceMappingURL comment; the
// upload plugin deletes them afterwards, so they never deploy. Without the
// variables no maps are generated at all.
export function sourceMapModeFor(environment: BuildEnvironment) {
  return shouldUploadSourceMaps(environment) ? "hidden" : false;
}

// VitePress runs a client and an SSR build through the same plugin list. Only
// the client bundle reaches browsers, so only its maps are worth uploading, and
// never in the dev server.
function isClientBuild(_config: unknown, configEnvironment: ConfigEnvironment) {
  return configEnvironment.command === "build" && !configEnvironment.isSsrBuild;
}

const REDACTED_TOKEN = "[redacted]";

// The plugin only logs upload errors unless an errorHandler is given, and the
// build would then ship with minified production stack traces. Rethrowing
// fails the build. The message is rebuilt without the original error so a token
// echoed by the CLI or an HTTP client can never reach the build log.
export function createUploadErrorHandler(authToken: string) {
  return (error: Error) => {
    const message = error.message.split(authToken).join(REDACTED_TOKEN);
    throw new Error(`Sentry source map upload failed: ${message}`);
  };
}

export function buildSentryVitePlugins(environment: BuildEnvironment) {
  if (!shouldUploadSourceMaps(environment)) {
    return [];
  }
  const plugins = sentryVitePlugin({
    authToken: environment.SENTRY_AUTH_TOKEN,
    org: environment.SENTRY_ORG,
    project: environment.SENTRY_PROJECT,
    telemetry: false,
    errorHandler: createUploadErrorHandler(environment.SENTRY_AUTH_TOKEN!),
    sourcemaps: { filesToDeleteAfterUpload: [SOURCE_MAP_FILES_GLOB] },
  });
  return plugins.map((plugin) => ({ ...plugin, apply: isClientBuild }));
}
