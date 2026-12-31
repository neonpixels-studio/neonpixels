import { describe, it, expect } from "vitest";
import { mount, shallowMount } from "@vue/test-utils";
import PrivacyPolicy from "@components/PrivacyPolicy.vue";
import ContactForm from "@components/ContactForm.vue";
import { MAIN_CONTENT_ID } from "@theme/a11y";
import { GA_MEASUREMENT_ID } from "@theme/analytics/loadGoogleAnalytics";
import { STUDIO_EMAIL, STUDIO_MAILTO } from "@theme/data/contact";
import { MANAGE_CHOICE_LABEL } from "@theme/analytics/analyticsConsent";

// shallowMount stubs child components, which would hide the list text and the
// real <a> that ExternalPolicyLink renders; unstub both so they stay assertable.
function mountPrivacyPolicy() {
  return shallowMount(PrivacyPolicy, {
    global: {
      stubs: {
        BulletList: false,
        BulletListItem: false,
        ExternalPolicyLink: false,
      },
    },
  });
}

describe("PrivacyPolicy", () => {
  it("renders correctly", () => {
    const wrapper = mountPrivacyPolicy();
    expect(wrapper.html()).toMatchSnapshot();
    wrapper.unmount();
  });

  it("exposes a single main landmark for the skip link to target", () => {
    // Same bypass-blocks contract as the homepage and 404 views (WCAG 2.4.1):
    // exactly one <main>, carrying the shared content id and tabindex="-1".
    const wrapper = mountPrivacyPolicy();
    const landmarks = wrapper.findAll("main");
    expect(landmarks).toHaveLength(1);
    expect(landmarks[0].attributes("id")).toBe(MAIN_CONTENT_ID);
    expect(landmarks[0].attributes("tabindex")).toBe("-1");
    wrapper.unmount();
  });

  it("renders the privacy policy heading", () => {
    const wrapper = mountPrivacyPolicy();
    expect(wrapper.find("h1").text()).toBe("Privacy Policy");
    wrapper.unmount();
  });

  it("describes what GA4 collects, why, and for how long", () => {
    // Loose content assertions (not an exact-copy pin) so future wording
    // tweaks don't need to touch this test - but the acceptance criteria this
    // page exists to satisfy (issue #149) is that it actually says these
    // things, not merely that a page exists.
    const wrapper = mountPrivacyPolicy();
    const text = wrapper.text();
    expect(text).toContain("Google Analytics");
    expect(text).toContain("Pageviews");
    expect(text).toContain("Interaction events");
    expect(text).toContain("14 months");
    expect(text).toContain(GA_MEASUREMENT_ID);
    wrapper.unmount();
  });

  it("discloses the GA4 cookies loadGoogleAnalytics.ts actually sets", () => {
    // Round-3 review finding: loadGoogleAnalyticsCookies.ts's own
    // clearGoogleAnalyticsCookies() already knows _ga/_ga_* exist (it clears
    // them on decline) - this page must actually disclose them too, not just
    // the pageview/event data GA4 sends over the wire.
    const wrapper = mountPrivacyPolicy();
    const text = wrapper.text();
    expect(text).toContain("_ga");
    expect(text).toMatch(/2 years/);
    wrapper.unmount();
  });

  it("points the manage-choice instruction at the banner's real control label", () => {
    // Regression coverage for the round-2 review finding: this page tells a
    // visitor to look for a control by name, so it must read the same
    // MANAGE_CHOICE_LABEL ConsentBanner.vue's button actually renders, not an
    // independently hand-typed copy the two could drift apart from.
    const wrapper = mountPrivacyPolicy();
    expect(wrapper.text()).toContain(MANAGE_CHOICE_LABEL);
    wrapper.unmount();
  });

  it("links out to Google's own privacy policy safely in a new tab", () => {
    const wrapper = mountPrivacyPolicy();
    const googleLink = wrapper.find(
      'a[href="https://policies.google.com/privacy"]',
    );
    expect(googleLink.exists()).toBe(true);
    expect(googleLink.attributes("target")).toBe("_blank");
    const relTokens = (googleLink.attributes("rel") ?? "").split(/\s+/);
    expect(relTokens).toContain("noopener");
    expect(relTokens).toContain("noreferrer");
    wrapper.unmount();
  });

  it("discloses Sentry error reporting and what a report contains", () => {
    const wrapper = mountPrivacyPolicy();
    const text = wrapper.text();
    expect(text).toContain("Error reporting");
    expect(text).toContain("Sentry");
    expect(text).toContain("stack trace");
    expect(text).toContain("sets no cookies");
    wrapper.unmount();
  });

  it("discloses the reports the browser sends for blocked content", () => {
    const wrapper = mountPrivacyPolicy();
    const text = wrapper.find("[data-browser-reports]").text();
    expect(text).toMatch(/browser itself sends a report to Sentry/);
    expect(text).toContain("Content-Security-Policy");
    expect(text).toMatch(/page where it happened/);
    expect(text).toMatch(/page you came from/);
    expect(text).toMatch(/What was blocked/);
    expect(text).toMatch(/Which rule blocked it/);
    expect(text).toMatch(/full text of the policy/);
    expect(text).toMatch(/line and column/);
    expect(text).toMatch(/user agent/);
    expect(text).toMatch(/query strings are not removed/);
    expect(text).toMatch(/IP address/);
    expect(text).toMatch(/no cookies/);
    wrapper.unmount();
  });

  it("limits the no-error and scrubbing claims to error reporting", () => {
    const wrapper = mountPrivacyPolicy();
    const text = wrapper.text().replace(/\s+/g, " ");
    expect(text).not.toContain("Nothing is sent when no error happens");
    expect(text).not.toContain("scrubbed from a report");
    expect(text).toContain("this site's error reporting code sends nothing");
    expect(text).toContain("scrubbed from an error report");
    expect(text).toContain("scrubbing described above does not apply");
    wrapper.unmount();
  });

  it("links out to Sentry's privacy policy safely in a new tab", () => {
    const wrapper = mountPrivacyPolicy();
    const sentryLink = wrapper.find('a[href="https://sentry.io/privacy/"]');
    expect(sentryLink.exists()).toBe(true);
    expect(sentryLink.attributes("target")).toBe("_blank");
    const relTokens = (sentryLink.attributes("rel") ?? "").split(/\s+/);
    expect(relTokens).toContain("noopener");
    expect(relTokens).toContain("noreferrer");
    wrapper.unmount();
  });

  it("links back to the homepage", () => {
    const wrapper = mountPrivacyPolicy();
    const homeLinks = wrapper.findAll('a[href="/"]');
    expect(homeLinks.length).toBeGreaterThan(0);
    wrapper.unmount();
  });

  describe("contact form disclosure", () => {
    // Controls that never carry visitor data: Netlify's form registration key
    // and the spam honeypot. Any other named control is treated as visitor
    // data, hidden or not, so a new field must be disclosed.
    const NON_VISITOR_FIELD_NAMES = ["form-name", "bot-field"];

    function contactFormFieldNames() {
      const form = mount(ContactForm);
      const names = form
        .findAll("input[name], textarea[name], select[name]")
        .map((control) => control.attributes("name") as string)
        .filter((name) => !NON_VISITOR_FIELD_NAMES.includes(name));
      form.unmount();
      return names;
    }

    it("no longer claims nothing can be typed on the site", () => {
      const wrapper = mountPrivacyPolicy();
      const text = wrapper.text();
      expect(text).not.toMatch(/nowhere on this site to type anything/i);
      expect(text).not.toMatch(/don't collect names/i);
      expect(text).not.toMatch(/email addresses, or any other information/i);
      wrapper.unmount();
    });

    it("lists exactly the fields the contact form sends", () => {
      const wrapper = mountPrivacyPolicy();
      const disclosed = wrapper
        .findAll("[data-contact-field]")
        .map((item) => item.attributes("data-contact-field"));
      const formFields = contactFormFieldNames();
      expect(formFields.length).toBeGreaterThan(0);
      expect([...disclosed].sort()).toEqual([...formFields].sort());
      wrapper.unmount();
    });

    it("names Netlify as the processor, linked like the others", () => {
      const wrapper = mountPrivacyPolicy();
      const netlifyLink = wrapper.find(
        'a[href="https://www.netlify.com/privacy/"]',
      );
      expect(netlifyLink.exists()).toBe(true);
      expect(netlifyLink.attributes("target")).toBe("_blank");
      const relTokens = (netlifyLink.attributes("rel") ?? "").split(/\s+/);
      expect(relTokens).toContain("noopener");
      expect(relTokens).toContain("noreferrer");
      expect(wrapper.text()).toContain("Netlify Forms");
      wrapper.unmount();
    });

    it("says the consent banner does not affect the form", () => {
      const wrapper = mountPrivacyPolicy();
      expect(wrapper.text()).toMatch(/banner has no effect on the form/i);
      wrapper.unmount();
    });

    it("lists the extra data Netlify stores with each submission", () => {
      const wrapper = mountPrivacyPolicy();
      const disclosure = wrapper.find("[data-netlify-data]");
      expect(disclosure.exists()).toBe(true);
      const text = disclosure.text();
      expect(text).toContain("Netlify Forms");
      expect(text).toMatch(/IP address/);
      expect(text).toMatch(/user agent/);
      expect(text).toMatch(/page you were on/);
      expect(text).toMatch(/time you submitted/);
      wrapper.unmount();
    });

    it("says submissions are kept until deletion is requested, with no time limit", () => {
      const wrapper = mountPrivacyPolicy();
      const retention = wrapper.find("[data-contact-retention]");
      expect(retention.exists()).toBe(true);
      expect(retention.text()).toContain(
        "kept until you ask us to delete them",
      );
      expect(retention.text()).not.toMatch(
        /\b(days?|weeks?|months?|years?)\b/i,
      );
      wrapper.unmount();
    });

    it("links the deletion request to the shared studio address", () => {
      const wrapper = mountPrivacyPolicy();
      const link = wrapper.find(`[data-contact-retention] a`);
      expect(link.attributes("href")).toBe(STUDIO_MAILTO);
      expect(link.text()).toBe(STUDIO_EMAIL);
      expect(STUDIO_MAILTO).toBe("mailto:info@neonpixels.dev");
      wrapper.unmount();
    });
  });
});
