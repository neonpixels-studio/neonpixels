// Thrown for a non-2xx Netlify Forms response. Its own module (not inside
// submitNetlifyForm.ts) so a component test can mock the network call and
// still build a real instance of this error.
export class NetlifyFormsStatusError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Netlify Forms submission failed: ${status}`);
    this.name = "NetlifyFormsStatusError";
    this.status = status;
  }
}
