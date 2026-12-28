import type { BrowserOptions } from "@sentry/vue";

// Derived from the SDK's own transport type: @sentry/core is installed twice
// at different versions, so importing its Envelope type directly would not match.
type SdkTransport = ReturnType<NonNullable<BrowserOptions["transport"]>>;
type Envelope = Parameters<SdkTransport["send"]>[0];
type EnvelopeItem = [unknown, { exception?: { values?: unknown[] } }];

export const sentEnvelopes: Envelope[] = [];

// A transport that records envelopes and never touches the network.
export function stubTransport() {
  return {
    send: async (envelope: Envelope) => {
      sentEnvelopes.push(envelope);
      return {};
    },
    flush: async () => true,
  };
}

export function sentExceptions() {
  return sentEnvelopes
    .flatMap((envelope) => envelope[1] as unknown as EnvelopeItem[])
    .map(([, payload]) => JSON.stringify(payload.exception?.values ?? []));
}

// The SDK drops errors whose stack has no frame from an allowed origin, and a
// vitest stack points at a local file, so give the error a first-party frame.
export function errorFrom(scriptUrl: string, message: string) {
  const error = new Error(message);
  error.stack = `Error: ${message}\n    at ${scriptUrl}:1:1`;
  return error;
}

export function rejectionOf(reason: unknown) {
  return Object.assign(new Event("unhandledrejection"), {
    reason,
    promise: Promise.resolve(),
  });
}
