import { captureException } from "@sentry/vue";
import { NetlifyFormsStatusError } from "./NetlifyFormsStatusError";

// The one place the contact form talks to Sentry, so tests can stub it.
// Only a non-2xx response is reported (a lost message the studio should hear
// about). Timeouts (TimeoutError) and offline TypeErrors are visitor-side
// connectivity noise and are skipped. The payload is rebuilt from the status
// alone, so no field value can ride along. captureException is a no-op when
// Sentry was never initialised (dev, no DSN); the try/catch makes sure
// reporting can never break the form's own error handling.
export function reportSubmitFailure(error: unknown): void {
  if (!(error instanceof NetlifyFormsStatusError)) {
    return;
  }
  try {
    captureException(new NetlifyFormsStatusError(error.status));
  } catch {
    // Reporting is best effort.
  }
}
