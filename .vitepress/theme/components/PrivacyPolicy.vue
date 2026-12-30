<script setup lang="ts">
import BulletList from "./BulletList.vue";
import ExternalPolicyLink from "./ExternalPolicyLink.vue";
import { MAIN_CONTENT_ID } from "../a11y";
import { GA_MEASUREMENT_ID } from "../analytics/loadGoogleAnalytics";
import { MANAGE_CHOICE_LABEL } from "../analytics/analyticsConsent";
import { PROJECTS } from "../data/projects";
import { STUDIO_EMAIL, STUDIO_MAILTO } from "../data/contact";

// Shared across every section heading/body paragraph below so the five
// sections read consistently and a font-size/color tweak only has one place
// to land, instead of restating each section's markup by hand.
const SECTION_HEADING_CLASS =
  "font-display m-0 mb-4 text-[20px] font-black tracking-[-0.015em] text-[#f2f2f4]";
const BODY_TEXT_CLASS = "text-fg-muted m-0 text-[15.5px] leading-[1.8]";

// PROJECTS is the same source NeonPixelsPage.vue's hero pills and footer
// links read from - deriving the hostnames and count from it here means
// adding/removing/renaming a project can't leave this page quietly wrong
// the way a hand-typed domain list and "the four project links" would.
const PROJECT_COUNT = PROJECTS.length;
const PROJECT_HOSTNAMES = PROJECTS.map(
  (project) => new URL(project.url).hostname,
).join(", ");

// What GA4 actually records once a visitor accepts the banner. Kept as data
// (rendered by BulletList below) rather than three hand-written <li> blocks so a
// future addition — e.g. a CTA-click event — is a one-line array edit, not a
// fourth copy-pasted list item.
const COLLECTED_DATA_POINTS = [
  "Pageviews - which pages on this site you visit and roughly how long you stay.",
  `Interaction events GA4 records automatically via its Enhanced Measurement setting - such as outbound clicks on the project links (${PROJECT_HOSTNAMES}) - so we can tell which project people are actually curious about.`,
  "Standard technical details GA4 collects automatically for any hit: an approximate location derived from IP address (not the IP address itself), device/browser type, and referring site.",
  'Two first-party cookies GA4 itself sets once you accept - _ga and _ga_<container-id> - which hold a random id so repeat visits can be counted as the same visitor. Both expire automatically after about 2 years, or sooner if you decline (see "Your choice" below).',
];

// The fields the homepage contact form (ContactForm.vue) sends. Kept as data
// so the list below renders from it; PrivacyPolicy.test.ts compares these
// names against the form's real inputs, so a new form field fails the test
// until it is described here.
const CONTACT_FORM_FIELDS = [
  { name: "name", description: "the name you type in" },
  { name: "email", description: "the email address you type in" },
  { name: "message", description: "the message you write" },
];

// What Netlify Forms stores alongside the fields above. These come from
// Netlify, not from ContactForm.vue, so the form-field test can't catch them.
const NETLIFY_SUBMISSION_DATA_POINTS = [
  "your IP address",
  "your browser's user agent",
  "the page you were on when you submitted the form",
  "and the time you submitted it",
];

// What an error report carries. Sentry error reporting sends no user info and
// sets no cookies (see .vitepress/theme/error-reporting.ts), so unlike GA4 it
// needs no consent and runs for every visitor.
const ERROR_REPORT_DATA_POINTS = [
  "The error message and a stack trace showing which of this site's scripts failed.",
  "The page address where it happened, with any query string and fragment removed, and the browser's name and version.",
  "A short trail of recent activity leading up to the error: clicks, page navigations, console messages, and the addresses of network requests the page made.",
];

// What the browser's own CSP violation report carries (report-uri and report-to
// in .vitepress/csp; fields are defined by the CSP and Reporting API specs). The
// policy has no 'report-sample', so no code excerpt is sent.
const BROWSER_REPORT_DATA_POINTS = [
  "The address of the page where it happened, and of the page you came from if the browser has it.",
  "What was blocked: the address of the resource, or a word such as inline when it had no address.",
  "Which rule blocked it, the full text of the policy, that the policy was being enforced, and the page's HTTP status code.",
  "When the browser can tell, the file that triggered it, with the line and column.",
  "Your browser's user agent, which names the browser, its version and usually your operating system.",
];
</script>

<template>
  <div class="bg-bg text-fg relative font-mono">
    <header
      class="border-border sticky top-0 z-30 flex items-center justify-between gap-6 border-b bg-[#08080ae6] px-10 py-[22px] backdrop-blur-md"
    >
      <a href="/" class="flex items-center gap-[11px]">
        <span
          class="font-display text-[15px] font-black tracking-[-0.01em] text-[#f2f2f4]"
        >
          NEON<span class="wordmark-gradient bg-clip-text text-transparent"
            >PIXELS</span
          >
        </span>
      </a>
      <a href="/" class="text-fg-subtle nav-link text-[12.5px]">
        ← back to home
      </a>
    </header>

    <main
      :id="MAIN_CONTENT_ID"
      tabindex="-1"
      class="relative z-[2] mx-auto max-w-[720px] px-10 py-20"
    >
      <div
        class="text-lime mb-6 flex items-center gap-3 text-[11.5px] tracking-[0.24em] uppercase"
      >
        <span class="bg-lime h-px w-6" />
        privacy
      </div>

      <h1
        class="font-display m-0 mb-8 text-[clamp(30px,3.6vw,46px)] leading-[1.02] font-black tracking-[-0.025em] text-[#f2f2f4]"
      >
        Privacy Policy
      </h1>

      <p :class="BODY_TEXT_CLASS" class="mb-8">
        This is a small studio site with one analytics tool, one error reporting
        tool, and a contact form bolted on. This page explains, in plain
        language, what they collect and why, and for how long the analytics,
        error reports, and contact messages are kept.
      </p>

      <section class="mb-10">
        <h2 :class="SECTION_HEADING_CLASS">What we collect</h2>
        <p :class="BODY_TEXT_CLASS" class="mb-4">
          If you accept the analytics banner, this site loads Google Analytics 4
          (GA4), which records:
        </p>
        <BulletList :items="COLLECTED_DATA_POINTS" class="mb-2" />
      </section>

      <section class="mb-10" data-section="contact-form">
        <h2 :class="SECTION_HEADING_CLASS">Contact form</h2>
        <p :class="BODY_TEXT_CLASS" class="mb-4">
          The contact form on the homepage collects what you type into it:
        </p>
        <ul
          class="text-fg-muted m-0 mb-4 flex list-none flex-col gap-2 pl-0 text-[15.5px] leading-[1.7]"
        >
          <li
            v-for="field in CONTACT_FORM_FIELDS"
            :key="field.name"
            :data-contact-field="field.name"
            class="flex gap-3"
          >
            <span class="text-lime">▸</span>
            <span>
              <strong>{{ field.name }}</strong> - {{ field.description }}
            </span>
          </li>
        </ul>
        <p :class="BODY_TEXT_CLASS">
          These are sent only when you submit the form, and we use them to read
          and answer your message. The form also has a hidden field meant to
          catch spam bots, which a real visitor never fills in and which carries
          nothing about you. The analytics banner has no effect on the form: it
          works the same whether you accept or decline.
        </p>
        <p :class="BODY_TEXT_CLASS" class="mt-4" data-netlify-data>
          Netlify Forms also stores some details with each submission:
          {{ NETLIFY_SUBMISSION_DATA_POINTS.join(", ") }}.
        </p>
      </section>

      <section class="mb-10">
        <h2 :class="SECTION_HEADING_CLASS">Error reporting</h2>
        <p :class="BODY_TEXT_CLASS" class="mb-4">
          When a script on this site crashes in your browser, the error is
          reported to Sentry so we can fix it. This does not depend on the
          analytics banner. An error report contains:
        </p>
        <BulletList :items="ERROR_REPORT_DATA_POINTS" class="mb-2" />
        <p :class="BODY_TEXT_CLASS">
          When no script crashes, this site's error reporting code sends
          nothing. Error reporting sets no cookies, sends no user information,
          and records no sessions or screen replays. Like any request, a report
          reaches Sentry's servers with your IP address, but we don't ask Sentry
          to record it. Emails, tokens and similar values are scrubbed from an
          error report before it leaves your browser.
        </p>
        <div data-browser-reports>
          <p :class="BODY_TEXT_CLASS" class="mt-4 mb-4">
            Separately, when your browser blocks something under this site's
            Content-Security-Policy (the rules for what a page may load or run),
            the browser itself sends a report to Sentry, even if no script
            crashed. This does not depend on the analytics banner either. That
            report contains:
          </p>
          <BulletList :items="BROWSER_REPORT_DATA_POINTS" class="mb-2" />
          <p :class="BODY_TEXT_CLASS">
            Because the browser sends these itself, the scrubbing described
            above does not apply to them, and query strings are not removed from
            the addresses they hold. The browser does remove fragments, user
            names and passwords from web addresses, and cuts other kinds of
            address down to their type, such as data. Like any request, the
            report reaches Sentry's servers with your IP address. The browser
            sends no cookies with it.
          </p>
        </div>
      </section>

      <section class="mb-10">
        <h2 :class="SECTION_HEADING_CLASS">Why</h2>
        <p :class="BODY_TEXT_CLASS">
          Analytics tells us which pages get read and which of the
          {{ PROJECT_COUNT }} project links get clicked, so we have a rough
          sense of what's worth spending more time on. Error reports and the
          browser's blocked-content reports tell us what is broken so we can fix
          it. The contact form lets you reach us, and what you send through it
          is used only to read and answer your message. Nothing collected here
          is used to advertise to you, build a profile of you, or follow you
          across other sites.
        </p>
      </section>

      <section class="mb-10" data-section="retention">
        <h2 :class="SECTION_HEADING_CLASS">How long it's kept</h2>
        <p :class="BODY_TEXT_CLASS">
          This site uses Google Analytics 4's own data retention controls, which
          cap event-level data at a maximum of 14 months before Google
          automatically deletes it - the exact window is a setting on the GA4
          property itself, not something this codebase controls. The _ga and
          _ga_* cookies mentioned above expire on their own after about 2 years,
          or are cleared immediately if you decline via the consent banner.
          Error reports and the browser's blocked-content reports are kept by
          Sentry for a limited time under its own retention settings.
        </p>
        <p :class="BODY_TEXT_CLASS" class="mt-4" data-contact-retention>
          Contact form submissions are kept until you ask us to delete them. To
          have yours deleted, email
          <a :href="STUDIO_MAILTO" class="nav-link text-fg-subtle underline">{{
            STUDIO_EMAIL
          }}</a>.
        </p>
      </section>

      <section class="mb-10">
        <h2 :class="SECTION_HEADING_CLASS">Who else sees it</h2>
        <p :class="BODY_TEXT_CLASS">
          Analytics data goes to Google, who processes it as described in
          <ExternalPolicyLink href="https://policies.google.com/privacy"
            >Google's own Privacy Policy</ExternalPolicyLink
          >. Contact form submissions go to Netlify, who hosts this site and
          receives and stores them through Netlify Forms, as described in
          <ExternalPolicyLink href="https://www.netlify.com/privacy/"
            >Netlify's Privacy Policy</ExternalPolicyLink
          >. Error reports and the browser's blocked-content reports go to
          Sentry, who processes them as described in
          <ExternalPolicyLink href="https://sentry.io/privacy/"
            >Sentry's Privacy Policy</ExternalPolicyLink
          >. This site has no other analytics, advertising, or tracking service
          embedded in it, and we don't sell or otherwise share this data
          ourselves.
        </p>
      </section>

      <section>
        <h2 :class="SECTION_HEADING_CLASS">Your choice</h2>
        <p :class="BODY_TEXT_CLASS" class="mb-4">
          Analytics: nothing loads until you accept the banner, and you can
          change your mind at any time using the "{{ MANAGE_CHOICE_LABEL }}"
          control that stays on-screen once you've decided. If your browser
          sends a Do Not Track or Global Privacy Control signal, analytics never
          loads at all and you're never asked. Error reporting and the browser's
          blocked-content reports do not depend on this choice, and neither does
          the contact form: nothing is sent through the form unless you fill it
          in and submit it.
        </p>
        <p class="text-fg-dim m-0 text-[13px] leading-[1.7]">
          GA4 measurement ID: {{ GA_MEASUREMENT_ID }}
        </p>
      </section>
    </main>
  </div>
</template>

<style scoped>
.nav-link {
  transition: color 0.2s ease;
}
.nav-link:hover {
  color: #e8e8ea;
}
</style>
