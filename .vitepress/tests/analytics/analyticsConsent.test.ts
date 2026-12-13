import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import {
  CONSENT_LIFETIME_MS,
  consentStorageKey,
  loadGoogleAnalytics,
} from "@neon-pixels/consent";
import {
  createMemoryStorage,
  stubPrivacySignal,
} from "@neon-pixels/consent/testing";
import {
  CONSENT_APP,
  LEGACY_CONSENT_STORAGE_KEY,
  createSiteConsent,
  consentStorage,
  hasStoredGrant,
} from "@theme/analytics/analyticsConsent";
import { GA_MEASUREMENT_ID } from "@theme/analytics/loadGoogleAnalytics";

// Behavior the package tests itself (expiry, malformed records, cookie
// clearing, GPC/DNT variants) is not repeated here: these tests cover this
// site's settings and the storage guard it keeps locally.

const STORAGE_KEY = "neonpixels:analytics-consent";
const DISABLE_FLAG = `ga-disable-${GA_MEASUREMENT_ID}`;

function windowFlags() {
  return window as unknown as Record<string, unknown>;
}

function storedRecord(choice: string) {
  return JSON.stringify({
    choice,
    expiresAt: Date.now() + CONSENT_LIFETIME_MS,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = "_ga=; max-age=0; path=/";
  delete windowFlags()[DISABLE_FLAG];
  delete (window as { dataLayer?: unknown[] }).dataLayer;
});

describe("site consent settings", () => {
  beforeEach(() => {
    vi.stubGlobal("navigator", stubPrivacySignal());
  });

  it("keeps the storage key returning visitors already have", () => {
    expect(consentStorageKey(CONSENT_APP)).toBe(STORAGE_KEY);
    expect(LEGACY_CONSENT_STORAGE_KEY).toBe("np-analytics-consent");
  });

  it("lets a second consent object see a choice made through the first", () => {
    const storage = createMemoryStorage({
      [STORAGE_KEY]: storedRecord("granted"),
    });
    const bannerConsent = createSiteConsent(storage);
    const ctaConsent = createSiteConsent(storage);
    expect(ctaConsent.status).toBe("granted");
    bannerConsent.deny();
    expect(ctaConsent.status).toBe("denied");
  });

  it("names only Google Analytics", () => {
    const consent = createSiteConsent(createMemoryStorage());
    expect(consent.services).toEqual(["analytics"]);
  });

  it("prompts a first-time visitor and stores a grant under the site key", () => {
    const storage = createMemoryStorage();
    const consent = createSiteConsent(storage);
    expect(consent.shouldPrompt).toBe(true);
    consent.grant();
    expect(consent.status).toBe("granted");
    expect(JSON.parse(storage.entries.get(STORAGE_KEY) ?? "{}").choice).toBe(
      "granted",
    );
  });

  it.each([
    ["accepted", "granted"],
    ["declined", "denied"],
  ])(
    "honors a bare %s choice stored under the legacy key and moves it to the site key",
    (legacyValue, expectedStatus) => {
      const storage = createMemoryStorage({
        [LEGACY_CONSENT_STORAGE_KEY]: legacyValue,
      });
      const consent = createSiteConsent(storage);
      expect(consent.status).toBe(expectedStatus);
      expect(consent.shouldPrompt).toBe(false);
      expect(storage.entries.has(LEGACY_CONSENT_STORAGE_KEY)).toBe(false);
      expect(storage.entries.has(STORAGE_KEY)).toBe(true);
    },
  );

  it("reads a record in the earlier accepted/declined shape under the site key", () => {
    const consent = createSiteConsent(
      createMemoryStorage({ [STORAGE_KEY]: storedRecord("accepted") }),
    );
    expect(consent.status).toBe("granted");
  });

  it.each([
    ["Global Privacy Control", { globalPrivacyControl: true }],
    ["Do Not Track", { doNotTrack: "1" }],
  ])(
    "never prompts or reports a grant for a visitor sending %s",
    (_name, signal) => {
      vi.stubGlobal("navigator", stubPrivacySignal(signal));
      const consent = createSiteConsent(
        createMemoryStorage({ [STORAGE_KEY]: storedRecord("granted") }),
      );
      expect(consent.status).toBe("signal");
      expect(consent.shouldPrompt).toBe(false);
    },
  );

  it("clears the Google Analytics cookies when deny() follows an earlier grant under a privacy signal", () => {
    vi.stubGlobal(
      "navigator",
      stubPrivacySignal({ globalPrivacyControl: true }),
    );
    document.cookie = "_ga=GA1.1.1; path=/";
    const consent = createSiteConsent(
      createMemoryStorage({ [STORAGE_KEY]: storedRecord("granted") }),
    );
    consent.deny();
    expect(document.cookie).not.toContain("_ga=GA1");
    expect(windowFlags()[DISABLE_FLAG]).toBe(true);
  });
});

describe("hasStoredGrant", () => {
  it("is false for a visitor who never answered", () => {
    expect(hasStoredGrant(createMemoryStorage())).toBe(false);
  });

  it.each([
    [STORAGE_KEY, storedRecord("granted")],
    [STORAGE_KEY, storedRecord("accepted")],
    [STORAGE_KEY, JSON.stringify({ choice: "granted", expiresAt: 1 })],
    [LEGACY_CONSENT_STORAGE_KEY, "accepted"],
  ])("is true for a grant stored under %s", (key, value) => {
    expect(hasStoredGrant(createMemoryStorage({ [key]: value }))).toBe(true);
  });

  it("lets the current key win over a stale legacy grant", () => {
    expect(
      hasStoredGrant(
        createMemoryStorage({
          [STORAGE_KEY]: storedRecord("denied"),
          [LEGACY_CONSENT_STORAGE_KEY]: "accepted",
        }),
      ),
    ).toBe(false);
  });

  it.each([
    [STORAGE_KEY, storedRecord("denied")],
    [STORAGE_KEY, "not json"],
    [LEGACY_CONSENT_STORAGE_KEY, "declined"],
  ])("is false for %s holding %s", (key, value) => {
    expect(hasStoredGrant(createMemoryStorage({ [key]: value }))).toBe(false);
  });
});

describe("re-accepting after a decline", () => {
  it("clears the kill switch the decline set once the loader runs again", () => {
    vi.stubGlobal("navigator", stubPrivacySignal());
    const consent = createSiteConsent(createMemoryStorage());
    const scripts: unknown[] = [];
    const fakeDocument = {
      createElement: () => ({ async: false, src: "" }),
      head: { appendChild: (node: unknown) => scripts.push(node) },
    };
    const loadOnRealWindow = () =>
      loadGoogleAnalytics(GA_MEASUREMENT_ID, {
        document: fakeDocument,
        window,
      });

    consent.grant();
    loadOnRealWindow();
    consent.deny();
    expect(windowFlags()[DISABLE_FLAG]).toBe(true);
    consent.grant();
    loadOnRealWindow();

    expect(windowFlags()[DISABLE_FLAG]).toBe(false);
    expect(scripts).toHaveLength(1);
  });
});

describe("hasStoredGrant against the package's own records", () => {
  it("sees a grant the package wrote", () => {
    vi.stubGlobal("navigator", stubPrivacySignal());
    const storage = createMemoryStorage();
    createSiteConsent(storage).grant();
    expect(hasStoredGrant(storage)).toBe(true);
  });

  it("does not see a denial the package wrote", () => {
    vi.stubGlobal("navigator", stubPrivacySignal());
    const storage = createMemoryStorage();
    createSiteConsent(storage).deny();
    expect(hasStoredGrant(storage)).toBe(false);
  });
});

describe("consentStorage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads and writes the real localStorage when it is usable", () => {
    consentStorage.setItem(STORAGE_KEY, "granted");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("granted");
    consentStorage.removeItem(STORAGE_KEY);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("keeps a choice for the page when localStorage throws on access", () => {
    // Registers the original so unstubAllGlobals restores it after the
    // property is redefined below.
    vi.stubGlobal("localStorage", undefined);
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    try {
      expect(consentStorage.getItem(STORAGE_KEY)).toBeNull();
      consentStorage.setItem(STORAGE_KEY, "granted");
      expect(consentStorage.getItem(STORAGE_KEY)).toBe("granted");
    } finally {
      consentStorage.removeItem(STORAGE_KEY);
    }
  });

  it("can be imported where window does not exist", async () => {
    vi.stubGlobal("window", undefined);
    vi.resetModules();
    const module = await import("@theme/analytics/analyticsConsent");
    expect(module.consentStorage).toBeDefined();
  });
});
