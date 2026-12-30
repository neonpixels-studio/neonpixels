import { expect, test, type Locator, type Page } from "@playwright/test";
import type { E2eEngine } from "./support/engines.ts";
import { loadServedHeaders } from "./support/enforcedCsp.ts";
import { trackCspViolations } from "./support/cspViolations.ts";
import {
  partitionResourceFailures,
  trackPageErrors,
} from "./support/pageErrors.ts";
import { SENTRY_INGEST_ORIGIN } from "../.vitepress/sentry-dsn.ts";

const GTAG_URL_PATTERN = "https://www.googletagmanager.com/gtag/js**";
const CONSENT_STORAGE_KEY = "neonpixels:analytics-consent";
const GTAG_STUB = "window.__gtagStubLoaded = true;";

const SENTRY_INGEST_PATTERN = `${SENTRY_INGEST_ORIGIN}/**`;

// Chromium and WebKit log each failed request (the 404 navigation, the 500
// form POST) as a console error; Firefox logs nothing for it.
const FAILED_REQUEST_CONSOLE_ERRORS: Record<E2eEngine, number> = {
  chromium: 1,
  webkit: 1,
  firefox: 0,
};

// How long a started SDK gets to send something it should not.
const SENTRY_SETTLE_MS = 1000;
const SENTRY_THROW_SCRIPT_PATH = "/e2e-sentry-throw.js";
const SENTRY_THROW_SCRIPT = "Promise.reject(new Error('e2e sentry check'));";
const SDK_ENTRY_CHUNK_PATTERN = "**/assets/chunks/error-reporting.*.js";
const EARLY_THROW_SCRIPT_PATH = "/e2e-early-throw.js";
const EARLY_THROW_SCRIPT = `
  Promise.reject(new Error("e2e early rejection"));
  throw new Error("e2e early throw");
`;

// Requests the page sent to Sentry's ingest origin during the current test.
// Every test intercepts them (see the beforeEach below), so nothing ever
// reaches the real project.
let sentryRequests: string[] = [];

test.beforeEach(async ({ page }) => {
  sentryRequests = [];
  await page.route(SENTRY_INGEST_PATTERN, async (route) => {
    sentryRequests.push(route.request().url());
    await route.fulfill({ status: 200, body: "{}" });
  });
});

// Stubs the Google Tag loader so nothing leaves the machine, while still
// counting requests. The stub is served as a real script, so the page's CSP
// still has to allow the origin for it to execute.
async function stubGtag(page: Page) {
  const requests: string[] = [];
  await page.route(GTAG_URL_PATTERN, async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ contentType: "text/javascript", body: GTAG_STUB });
  });
  return requests;
}

// Intercepts the Netlify Forms POST so no test ever reaches the real backend.
// The mutable `response` lets a test flip the endpoint from failing to
// succeeding between submits.
async function interceptFormPosts(
  page: Page,
  response: { status: number } = { status: 200 },
) {
  const formPosts: string[] = [];
  await page.route(
    (url) => url.pathname === "/",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      formPosts.push(route.request().postData() ?? "");
      await route.fulfill({ status: response.status, body: "ok" });
    },
  );
  return formPosts;
}

function readStoredConsent(page: Page) {
  return page.evaluate((key) => {
    const rawValue = window.localStorage.getItem(key);
    return rawValue === null ? null : JSON.parse(rawValue).choice;
  }, CONSENT_STORAGE_KEY);
}

function consentBanner(page: Page) {
  return page.getByRole("region", { name: "Analytics consent" });
}

function footerPrivacyLink(page: Page) {
  return page
    .getByRole("contentinfo")
    .getByRole("link", { name: "privacy policy" });
}

// novalidate is only set after hydration. The whole page is one Vue app, so
// this also means the nav and pill handlers are live.
async function expectHydrated(page: Page) {
  await expect(page.locator("form[name='contact']")).toHaveAttribute(
    "novalidate",
    "",
  );
}

async function gotoHydratedHome(page: Page) {
  const pageErrors = trackPageErrors(page);
  await stubGtag(page);
  await page.goto("/");
  await expectHydrated(page);
  return pageErrors;
}

// WebKit on macOS only tabs to links with Option held.
function tabKeyFor(browserName: string) {
  return browserName === "webkit" && process.platform === "darwin"
    ? "Alt+Tab"
    : "Tab";
}

test("serves the production CSP header", async ({ page }) => {
  const response = await page.goto("/");
  const csp = response?.headers()["content-security-policy"] ?? "";
  expect(csp).toBe(loadServedHeaders()["Content-Security-Policy"]);
  expect(csp).not.toContain("unsafe-inline");
});

test("serves every header the build generated, reporting to itself", async ({
  page,
}) => {
  const response = await page.goto("/");
  const served = response?.headers() ?? {};
  for (const [name, value] of Object.entries(loadServedHeaders())) {
    expect(served[name.toLowerCase()], name).toBe(value);
  }
});

test("hydrates the footer with the server-rendered copyright year", async ({
  page,
}) => {
  const pageErrors = trackPageErrors(page);
  await stubGtag(page);

  const response = await page.goto("/");
  const serverYear = (await response?.text())?.match(/© (\d{4}) · built dark/);
  expect(serverYear, "year missing from the served HTML").toBeTruthy();
  // The banner only renders on the client, so this proves Vue hydrated.
  await expect(consentBanner(page)).toBeVisible();
  await expect(page.getByRole("contentinfo")).toContainText(
    `© ${serverYear?.[1]} · built dark · shipped colorful`,
  );
  expect(pageErrors).toEqual([]);
});

test("the footer privacy link stays available after declining and opens /privacy", async ({
  page,
}) => {
  const cspViolations = await trackCspViolations(page);
  const pageErrors = trackPageErrors(page);
  await stubGtag(page);

  await page.goto("/");
  await consentBanner(page).getByRole("button", { name: "Decline" }).click();
  await footerPrivacyLink(page).click();

  await expect(page).toHaveURL("/privacy");
  await expect(
    page.getByRole("heading", { level: 1, name: /privacy/i }),
  ).toBeVisible();
  expect(cspViolations).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("an old /privacy.html address serves the policy, canonical /privacy", async ({
  page,
}) => {
  const pageErrors = trackPageErrors(page);
  await stubGtag(page);

  await page.goto("/privacy.html");

  await expect(
    page.getByRole("heading", { level: 1, name: /privacy/i }),
  ).toBeVisible();
  await expect(page.locator("link[rel='canonical']")).toHaveAttribute(
    "href",
    "https://neonpixels.dev/privacy",
  );
  expect(pageErrors).toEqual([]);
});

test("the footer privacy link shows under a browser privacy signal", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "globalPrivacyControl", { value: true });
  });
  await page.goto("/");
  // The banner would have shown by the time the app has hydrated.
  await expectHydrated(page);
  await expect(consentBanner(page)).toBeHidden();
  await expect(footerPrivacyLink(page)).toBeVisible();
});

test.describe("consent banner", () => {
  test("accept loads gtag, persists, and reloads without the banner", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = trackPageErrors(page);
    const gtagRequests = await stubGtag(page);

    await page.goto("/");
    await expect(consentBanner(page)).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(gtagRequests).toHaveLength(0);

    await consentBanner(page).getByRole("button", { name: "Accept" }).click();
    await expect(consentBanner(page)).toBeHidden();
    await expect.poll(() => gtagRequests.length).toBe(1);
    await page.waitForLoadState("networkidle");
    expect(gtagRequests).toHaveLength(1);
    await expect.poll(() => readStoredConsent(page)).toBe("granted");

    await page.reload();
    await expect(consentBanner(page)).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Analytics choice" }),
    ).toBeVisible();
    await expect.poll(() => gtagRequests.length).toBe(2);
    await page.waitForLoadState("networkidle");
    expect(gtagRequests).toHaveLength(2);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("decline never loads gtag and the choice survives a reload", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = trackPageErrors(page);
    const gtagRequests = await stubGtag(page);

    await page.goto("/");
    await consentBanner(page).getByRole("button", { name: "Decline" }).click();
    await expect(consentBanner(page)).toBeHidden();
    await expect.poll(() => readStoredConsent(page)).toBe("denied");

    await page.reload();
    await expect(
      page.getByRole("button", { name: "Analytics choice" }),
    ).toBeVisible();
    await expect(consentBanner(page)).toBeHidden();
    expect(gtagRequests).toHaveLength(0);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("contact form", () => {
  test("hydrated empty submit shows the invalid state and does not navigate", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = trackPageErrors(page);
    await stubGtag(page);
    const formPosts = await interceptFormPosts(page);

    await page.goto("/");
    await expectHydrated(page);
    const form = page.locator("form[name='contact']");

    const startUrl = page.url();
    await form.getByRole("button", { name: "send message" }).click();

    await expect(page.locator("#contact-email-error")).toHaveText(
      "Enter your email address.",
    );
    await expect(page.locator("#contact-message-error")).toHaveText(
      "Enter a message.",
    );
    await expect(page.locator("#contact-email")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(page.locator("#contact-email")).toBeFocused();
    expect(page.url()).toBe(startUrl);
    expect(formPosts).toEqual([]);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("valid submit posts to the intercepted endpoint and shows success", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = trackPageErrors(page);
    await stubGtag(page);
    const formPosts = await interceptFormPosts(page);

    await page.goto("/");
    await expectHydrated(page);
    const form = page.locator("form[name='contact']");
    await page.locator("#contact-email").fill("dev@example.com");
    await page.locator("#contact-message").fill("Hello from the smoke test");
    await form.getByRole("button", { name: "send message" }).click();

    await expect(page.getByRole("status")).toContainText("that landed");
    expect(formPosts).toHaveLength(1);
    expect(formPosts[0]).toContain("form-name=contact");
    expect(formPosts[0]).toContain("email=dev%40example.com");
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("contact form server error", () => {
  test("a 500 shows the alert, keeps the fields, and a retry succeeds", async ({
    page,
    browserName,
  }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = trackPageErrors(page);
    await stubGtag(page);
    const response = { status: 500 };
    const formPosts = await interceptFormPosts(page, response);

    await page.goto("/");
    await expectHydrated(page);
    const form = page.locator("form[name='contact']");
    await page.locator("#contact-email").fill("dev@example.com");
    await page.locator("#contact-message").fill("Hello from the smoke test");
    await form.getByRole("button", { name: "send message" }).click();

    const alert = page.getByRole("alert");
    await expect(alert).toHaveText(
      "That didn't send. Please try again in a moment, or email info@neonpixels.dev.",
    );
    await expect(alert.getByRole("link")).toHaveAttribute(
      "href",
      "mailto:info@neonpixels.dev",
    );
    await expect(page.getByRole("status")).toBeEmpty();
    await expect(page.locator("#contact-email")).toHaveValue("dev@example.com");
    await expect(page.locator("#contact-message")).toHaveValue(
      "Hello from the smoke test",
    );
    expect(formPosts).toHaveLength(1);
    expect(formPosts[0]).toContain("form-name=contact");
    expect(formPosts[0]).toContain("email=dev%40example.com");
    expect(formPosts[0]).toContain("message=Hello+from+the+smoke+test");

    response.status = 200;
    await form.getByRole("button", { name: "send message" }).click();

    await expect(page.getByRole("status")).toContainText("that landed");
    await expect(page.getByRole("alert")).toBeEmpty();
    expect(formPosts).toHaveLength(2);
    expect(formPosts[1]).toContain("form-name=contact");
    expect(formPosts[1]).toContain("email=dev%40example.com");
    expect(formPosts[1]).toContain("message=Hello+from+the+smoke+test");
    expect(cspViolations).toEqual([]);
    // A failed submit logs the component's error, plus a failed-resource line
    // in Chromium and WebKit only. Anything else is a bug.
    const { resourceFailures, otherErrors: unexpectedErrors } =
      partitionResourceFailures(pageErrors);
    expect(resourceFailures).toHaveLength(
      FAILED_REQUEST_CONSOLE_ERRORS[browserName],
    );
    for (const failure of resourceFailures) {
      expect(failure).toMatch(/status of 500\b/);
    }
    expect(unexpectedErrors).toHaveLength(1);
    expect(unexpectedErrors[0]).toContain("Contact form submission failed");
  });
});

test.describe("error reporting", () => {
  test("an unhandled rejection from a site script reaches the intercepted ingest origin without a CSP violation", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    await stubGtag(page);
    await page.route(`**${SENTRY_THROW_SCRIPT_PATH}`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: SENTRY_THROW_SCRIPT,
      }),
    );

    await page.goto("/");
    // The SDK starts once the page is idle, so wait for it before throwing.
    await page.waitForFunction(() => "__SENTRY__" in window);
    await expect
      .poll(async () => {
        await page.evaluate((path) => {
          const script = document.createElement("script");
          script.src = path;
          document.body.append(script);
        }, SENTRY_THROW_SCRIPT_PATH);
        return sentryRequests.length;
      })
      .toBeGreaterThan(0);
    expect(cspViolations).toEqual([]);
  });

  test("errors thrown before the SDK starts are sent once it has started", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    await stubGtag(page);
    await page.route(`**${EARLY_THROW_SCRIPT_PATH}`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: EARLY_THROW_SCRIPT,
      }),
    );
    const sentBodies: string[] = [];
    await page.route(SENTRY_INGEST_PATTERN, async (route) => {
      sentBodies.push(route.request().postData() ?? "");
      await route.fulfill({ status: 200, body: "{}" });
    });
    // Holds the SDK back, so the script below certainly runs before it starts.
    let releaseSdk = () => {};
    const sdkReleased = new Promise<void>((resolve) => {
      releaseSdk = resolve;
    });
    await page.route(SDK_ENTRY_CHUNK_PATTERN, async (route) => {
      await sdkReleased;
      await route.continue();
    });

    const sdkRequested = page.waitForRequest(SDK_ENTRY_CHUNK_PATTERN);
    await page.goto("/");
    await sdkRequested;
    await page.addScriptTag({ url: EARLY_THROW_SCRIPT_PATH });
    releaseSdk();

    await expect.poll(() => sentBodies.join()).toContain("e2e early throw");
    await expect.poll(() => sentBodies.join()).toContain("e2e early rejection");
    expect(cspViolations).toEqual([]);
  });

  test("a normal page load sends nothing to Sentry", async ({ page }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = trackPageErrors(page);
    await stubGtag(page);

    await page.goto("/");
    // The SDK registers its global once initialized, so an empty list below
    // proves a running SDK sent nothing rather than one that never started.
    await page.waitForFunction(() => "__SENTRY__" in window);
    await page.waitForTimeout(SENTRY_SETTLE_MS);
    // The SDK flushes sessions and client reports when the page is hidden.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(SENTRY_SETTLE_MS);
    expect(sentryRequests).toEqual([]);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("privacy page", () => {
  test("/privacy rewrite hydrates and reopens the analytics choice", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = trackPageErrors(page);
    await stubGtag(page);

    const response = await page.goto("/privacy");
    expect(response?.status()).toBe(200);
    expect(page.url()).toMatch(/\/privacy$/);
    await expect(
      page.getByRole("heading", { level: 1, name: /privacy/i }),
    ).toBeVisible();

    await consentBanner(page).getByRole("button", { name: "Decline" }).click();
    await expect(consentBanner(page)).toBeHidden();
    await page.getByRole("button", { name: "Analytics choice" }).click();
    await expect(consentBanner(page)).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("404 page", () => {
  test("serves NotFound with a 404 status, hydrates, and echoes the path", async ({
    page,
    browserName,
  }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = trackPageErrors(page);
    await stubGtag(page);

    const response = await page.goto("/does-not-exist");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("404");
    // The path echo is only filled in on mount, so this proves hydration.
    await expect(page.locator("main")).toContainText("cat /does-not-exist");
    await page.waitForLoadState("networkidle");
    expect(cspViolations).toEqual([]);
    const { resourceFailures, otherErrors } =
      partitionResourceFailures(pageErrors);
    expect(otherErrors).toEqual([]);
    expect(resourceFailures).toHaveLength(
      FAILED_REQUEST_CONSOLE_ERRORS[browserName],
    );
    for (const failure of resourceFailures) {
      expect(failure).toMatch(/status of 404\b/);
    }
  });
});

test.describe("mobile nav menu", () => {
  const PHONE_VIEWPORT = { width: 375, height: 667 };
  const OUTSIDE_TAP_BOTTOM_OFFSET_PX = 20;
  const DESKTOP_VIEWPORT = { width: 1024, height: 768 };
  const NAV_LABELS = ["projects", "about", "contact"];

  test.use({ viewport: PHONE_VIEWPORT });

  function menuToggle(page: Page) {
    // A CSS locator, because getByRole skips the toggle once md: hides it.
    return page.locator("button[aria-controls='mobile-menu']");
  }

  function mobileMenu(page: Page) {
    return page.locator("#mobile-menu");
  }

  // The desktop links are direct children of the nav; the mobile ones live in
  // the menu panel.
  function desktopLinks(page: Page) {
    return page.locator("nav > a.nav-link");
  }

  async function openMenu(page: Page) {
    await menuToggle(page).click();
    await expect(menuToggle(page)).toHaveAttribute("aria-expanded", "true");
  }

  async function expectMenuClosed(page: Page) {
    await expect(menuToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(mobileMenu(page)).toBeHidden();
  }

  test("toggle opens and closes the menu, showing menu links and hiding desktop links", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    const pageErrors = await gotoHydratedHome(page);

    await expectMenuClosed(page);
    await expect(desktopLinks(page).first()).toBeHidden();

    await openMenu(page);
    await expect(mobileMenu(page)).toBeVisible();
    for (const label of NAV_LABELS) {
      await expect(
        mobileMenu(page).getByRole("link", { name: label, exact: true }),
      ).toBeVisible();
    }
    await expect(desktopLinks(page)).toHaveCount(NAV_LABELS.length);
    for (const desktopLink of await desktopLinks(page).all()) {
      await expect(desktopLink).toBeHidden();
    }

    await menuToggle(page).click();
    await expectMenuClosed(page);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("following the contact link closes the menu and scrolls to the contact section", async ({
    page,
  }) => {
    const pageErrors = await gotoHydratedHome(page);
    await expect(page.locator("#contact")).not.toBeInViewport();

    await openMenu(page);
    await mobileMenu(page)
      .getByRole("link", { name: "contact", exact: true })
      .click();

    await expect(mobileMenu(page)).toBeHidden();
    await expect(menuToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page).toHaveURL(/#contact$/);
    await expect(page.locator("#contact")).toBeInViewport();
    await expect(page.locator("#contact")).toBeFocused();
    expect(pageErrors).toEqual([]);
  });

  test("Escape closes the menu and returns focus to the toggle", async ({
    page,
  }) => {
    const pageErrors = await gotoHydratedHome(page);

    await openMenu(page);
    // Move focus off the toggle, since a click already focuses it and the
    // focus-return check would pass without the handler doing anything.
    const firstMenuLink = mobileMenu(page).getByRole("link").first();
    await firstMenuLink.focus();
    await expect(firstMenuLink).toBeFocused();
    await page.keyboard.press("Escape");

    await expect(mobileMenu(page)).toBeHidden();
    await expect(menuToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(menuToggle(page)).toBeFocused();
    expect(pageErrors).toEqual([]);
  });

  test("tapping the page outside the nav closes the menu", async ({ page }) => {
    const pageErrors = await gotoHydratedHome(page);

    await openMenu(page);
    const urlBeforeTap = page.url();
    // Below the panel, which only covers the top of the page.
    await page.mouse.click(
      PHONE_VIEWPORT.width / 2,
      PHONE_VIEWPORT.height - OUTSIDE_TAP_BOTTOM_OFFSET_PX,
    );

    await expectMenuClosed(page);
    expect(page.url()).toBe(urlBeforeTap);
    expect(pageErrors).toEqual([]);
  });

  test("widening the viewport to desktop closes an open menu", async ({
    page,
  }) => {
    const pageErrors = await gotoHydratedHome(page);

    await openMenu(page);
    await page.setViewportSize(DESKTOP_VIEWPORT);

    // The md: utilities already hide the panel at this width, so the state
    // itself (set by the matchMedia listener) is what proves it closed.
    await expect(menuToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(desktopLinks(page).first()).toBeVisible();
    await expect(menuToggle(page)).toBeHidden();

    // Back at phone width the panel must not have been left open.
    await page.setViewportSize(PHONE_VIEWPORT);
    await expectMenuClosed(page);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("footer while the consent prompt is open", () => {
  const VIEWPORTS = {
    phone: { width: 375, height: 667 },
    desktop: { width: 1280, height: 720 },
  };
  // 2px outline plus 2px offset, from style.css's focus ring.
  const FOCUS_RING_REACH_PX = 4;
  // Layout positions are fractional, so edges that touch can differ by a hair.
  const SUBPIXEL_PX = 0.5;

  // Instant scrolling, so positions can be read as soon as a scroll is made.
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  function footerLinks(page: Page) {
    return page.getByRole("contentinfo").getByRole("link");
  }

  async function edgesOf(locator: Locator) {
    const box = await locator.boundingBox();
    expect(box, "element has no box").not.toBeNull();
    return { top: box!.y, bottom: box!.y + box!.height };
  }

  async function expectAbovePrompt(page: Page, link: Locator) {
    const prompt = await edgesOf(consentBanner(page));
    const { bottom } = await edgesOf(link);
    expect(bottom + FOCUS_RING_REACH_PX).toBeLessThanOrEqual(
      prompt.top + SUBPIXEL_PX,
    );
  }

  function scrollToPageEnd(page: Page) {
    return page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
  }

  function readReservedSpace(page: Page) {
    return page.evaluate(() =>
      parseFloat(getComputedStyle(document.body).paddingBottom),
    );
  }

  async function expectReservedSpaceToMatchPrompt(page: Page) {
    await expect
      .poll(async () => {
        const height = (await consentBanner(page).boundingBox())?.height ?? 0;
        return Math.abs((await readReservedSpace(page)) - Math.ceil(height));
      })
      .toBe(0);
  }

  async function gotoOpenPrompt(page: Page) {
    await stubGtag(page);
    await page.goto("/");
    await expect(consentBanner(page)).toBeVisible();
  }

  // Puts the link's lower edge at the bottom of the viewport, under the prompt,
  // with focus on the element just before it.
  async function hideBehindPromptBeforeTab(link: Locator) {
    await link.evaluate((element) => {
      const focusable = [
        ...document.querySelectorAll<HTMLElement>("a[href], button, input"),
      ];
      const previous = focusable[focusable.indexOf(element as HTMLElement) - 1];
      previous.focus({ preventScroll: true });
      window.scrollBy(
        0,
        element.getBoundingClientRect().bottom - window.innerHeight,
      );
    });
  }

  for (const [size, viewport] of Object.entries(VIEWPORTS)) {
    test.describe(`${size} size`, () => {
      test.use({ viewport });

      test("reaches the footer privacy link before any choice", async ({
        page,
      }) => {
        const pageErrors = trackPageErrors(page);
        await gotoOpenPrompt(page);

        await scrollToPageEnd(page);
        for (const link of await footerLinks(page).all()) {
          await expectAbovePrompt(page, link);
        }
        await footerPrivacyLink(page).click();

        await expect(page).toHaveURL(/\/privacy(\.html)?$/);
        expect(await readStoredConsent(page)).toBeNull();
        expect(pageErrors).toEqual([]);
      });

      test("never leaves a keyboard-focused footer link behind the prompt", async ({
        page,
        browserName,
      }) => {
        const tabKey = tabKeyFor(browserName);
        await gotoOpenPrompt(page);
        const links = await footerLinks(page).all();
        expect(links.length).toBeGreaterThan(0);

        for (const link of links) {
          await hideBehindPromptBeforeTab(link);
          await page.keyboard.press(tabKey);
          await expect(link).toBeFocused();
          await expectAbovePrompt(page, link);
        }
      });
    });
  }

  // The prompt sits inside the strip that scroll padding marks as out of view,
  // so focusing its own controls must not drag the page around.
  test("does not scroll the page when focus moves within the prompt", async ({
    page,
    browserName,
  }) => {
    const tabKey = tabKeyFor(browserName);
    const readScrollPosition = () => page.evaluate(() => window.scrollY);
    await gotoOpenPrompt(page);
    await consentBanner(page).getByRole("button", { name: "Decline" }).click();
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight / 2),
    );
    const startPosition = await readScrollPosition();
    expect(startPosition).toBeGreaterThan(0);

    await page.getByRole("button", { name: "Analytics choice" }).click();
    const accept = consentBanner(page).getByRole("button", { name: "Accept" });
    await expect(accept).toBeFocused();
    expect(await readScrollPosition()).toBe(startPosition);

    await page.keyboard.press(tabKey);
    await expect(
      consentBanner(page).getByRole("button", { name: "Decline" }),
    ).toBeFocused();
    expect(await readScrollPosition()).toBe(startPosition);
  });

  test("reserves the prompt's height as it rewraps, until a choice is made", async ({
    page,
  }) => {
    const cspViolations = await trackCspViolations(page);
    await page.setViewportSize(VIEWPORTS.desktop);
    await gotoOpenPrompt(page);
    await expectReservedSpaceToMatchPrompt(page);
    const desktopSpace = await readReservedSpace(page);

    await page.setViewportSize(VIEWPORTS.phone);
    await expectReservedSpaceToMatchPrompt(page);
    expect(await readReservedSpace(page)).toBeGreaterThan(desktopSpace);

    await consentBanner(page).getByRole("button", { name: "Decline" }).click();
    await expect.poll(() => readReservedSpace(page)).toBe(0);
    expect(cspViolations).toEqual([]);
  });
});

test.describe("in-page link focus", () => {
  const LINKS = [
    { link: 'nav > a[href="#projects"]', target: "#projects" },
    { link: 'nav > a[href="#about"]', target: "#about" },
    { link: 'nav > a[href="#contact"]', target: "#contact" },
    { link: 'a.pill[href="#basin"]', target: "#basin" },
  ];
  // True when focus is on the first control at or after the target, which is
  // where Tab from the target should land.
  function isFocusOnNextControl(page: Page, selector: string) {
    return page.locator(selector).evaluate((target) => {
      const controls = document.querySelectorAll(
        "a[href], button, input:not([tabindex='-1'], [type='hidden']), textarea",
      );
      const next = [...controls].find(
        (control) =>
          target.compareDocumentPosition(control) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
      return next === document.activeElement;
    });
  }

  function hasFocusRing(page: Page, selector: string) {
    return page
      .locator(selector)
      .evaluate((target) => target.matches(":focus-visible"));
  }

  for (const { link, target } of LINKS) {
    test(`a mouse click on ${link} focuses ${target} without a ring`, async ({
      page,
      browserName,
    }) => {
      const pageErrors = await gotoHydratedHome(page);

      await page.locator(link).click();

      await expect(page.locator(target)).toBeFocused();
      await expect(page.locator(target)).toBeInViewport();
      expect(await hasFocusRing(page, target)).toBe(false);
      await page.keyboard.press(tabKeyFor(browserName));
      expect(await isFocusOnNextControl(page, target)).toBe(true);

      await page.goBack();
      await expect(page).toHaveURL(/\/$/);
      expect(pageErrors).toEqual([]);
    });
  }

  test("the skip link scrolls to and focuses the main content", async ({
    page,
  }) => {
    const pageErrors = await gotoHydratedHome(page);
    const readScrollPosition = () => page.evaluate(() => window.scrollY);
    await page.evaluate(() =>
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: "instant",
      }),
    );
    const startPosition = await readScrollPosition();

    await page.locator("a.skip-link").press("Enter");

    await expect(page.locator("#main-content")).toBeFocused();
    expect(await hasFocusRing(page, "#main-content")).toBe(true);
    await expect.poll(readScrollPosition).toBeLessThan(startPosition / 2);
    expect(pageErrors).toEqual([]);
  });

  test("following a link from the keyboard focuses the target with a ring", async ({
    page,
  }) => {
    const pageErrors = await gotoHydratedHome(page);

    await page.locator('nav > a[href="#about"]').press("Enter");

    await expect(page.locator("#about")).toBeFocused();
    expect(await hasFocusRing(page, "#about")).toBe(true);
    await expect(page.locator("#about")).toHaveCSS("outline-offset", "-4px");
    await expect(page).toHaveURL(/#about$/);
    expect(pageErrors).toEqual([]);
  });
});
