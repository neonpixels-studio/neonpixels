import { describe, it, expect, vi, afterEach } from "vitest";
import { mount } from "@vue/test-utils";
import ConsentBanner from "@components/ConsentBanner.vue";
import ProjectSummary from "@components/ProjectSummary.vue";
import { stubPrivacySignal } from "@neon-pixels/consent/testing";
import { PROJECTS } from "@theme/data/projects";

// The package's loaders are replaced so no gtag.js script is added to the test
// DOM; consent state and storage are the real code.
vi.mock("@neon-pixels/consent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@neon-pixels/consent")>()),
  loadGoogleAnalytics: vi.fn(),
}));
const trackGoogleAnalyticsEventMock = vi.fn();
vi.mock("@theme/analytics/loadGoogleAnalytics", () => ({
  GA_MEASUREMENT_ID: "G-TEST",
  trackGoogleAnalyticsEvent: (...args: unknown[]) =>
    trackGoogleAnalyticsEventMock(...args),
}));

describe("consent storage shared by ConsentBanner and ProjectSummary", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("shows the banner's choice to the CTA when localStorage is blocked", async () => {
    vi.stubGlobal("navigator", stubPrivacySignal());
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    const banner = mount(ConsentBanner);
    const summary = mount(ProjectSummary, { props: { project: PROJECTS[0] } });

    await summary.find("a").trigger("click");
    expect(trackGoogleAnalyticsEventMock).not.toHaveBeenCalled();

    await banner.findAll("button")[0].trigger("click");
    await summary.find("a").trigger("click");
    expect(trackGoogleAnalyticsEventMock).toHaveBeenCalledTimes(1);

    banner.unmount();
    summary.unmount();
  });
});
