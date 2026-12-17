import { NetlifyFormsStatusError } from "./NetlifyFormsStatusError";

const STATUS_TAG = "netlify_forms_status";
const FINGERPRINT_PREFIX = "netlify-forms-status";

// The one place the contact form talks to Sentry, so tests can stub it.
// An allowlist: only a non-2xx response is reported (a lost message the studio
// should hear about). Everything else is skipped, including timeouts
// (TimeoutError), offline TypeErrors and unexpected errors, which stay in the
// console. The exception payload is rebuilt from
// the status alone, so no field value rides along in the event itself. captureException is a no-op when
// Sentry was never initialised (dev, no DSN); the try/catch makes sure
// reporting can never break the form's own error handling. The SDK is imported
// on demand, so it stays out of the critical load path (perf budget). It is
// the same chunk start-error-reporting.ts loads, so the initialised client is
// reused.
export async function reportSubmitFailure(error: unknown): Promise<void> {
  if (!(error instanceof NetlifyFormsStatusError)) {
    return;
  }
  try {
    const { captureException } = await import("@sentry/vue");
    captureException(new NetlifyFormsStatusError(error.status), {
      tags: { [STATUS_TAG]: String(error.status) },
      // One Sentry issue per status, so a new kind of failure alerts.
      fingerprint: [FINGERPRINT_PREFIX, String(error.status)],
    });
  } catch (reportingError) {
    console.warn("Contact form failure could not be reported", reportingError);
  }
}
