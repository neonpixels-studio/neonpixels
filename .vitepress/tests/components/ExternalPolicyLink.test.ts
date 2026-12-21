import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import ExternalPolicyLink from "@components/ExternalPolicyLink.vue";

const POLICY_URL = "https://example.test/privacy";

describe("ExternalPolicyLink", () => {
  it("renders correctly", () => {
    const wrapper = mount(ExternalPolicyLink, {
      props: { href: POLICY_URL },
      slots: { default: "Example's Privacy Policy" },
    });
    expect(wrapper.html()).toMatchSnapshot();
    wrapper.unmount();
  });

  it("uses the href prop and renders the slot as the link text", () => {
    const wrapper = mount(ExternalPolicyLink, {
      props: { href: POLICY_URL },
      slots: { default: "Example's Privacy Policy" },
    });
    expect(wrapper.element.tagName).toBe("A");
    expect(wrapper.attributes("href")).toBe(POLICY_URL);
    expect(wrapper.text()).toBe("Example's Privacy Policy");
    wrapper.unmount();
  });

  it("opens in a new tab with noopener and noreferrer", () => {
    const wrapper = mount(ExternalPolicyLink, {
      props: { href: POLICY_URL },
    });
    expect(wrapper.attributes("target")).toBe("_blank");
    const relTokens = (wrapper.attributes("rel") ?? "").split(/\s+/);
    expect(relTokens).toContain("noopener");
    expect(relTokens).toContain("noreferrer");
    wrapper.unmount();
  });

  it("keeps the shared link classes", () => {
    const wrapper = mount(ExternalPolicyLink, {
      props: { href: POLICY_URL },
    });
    expect(wrapper.classes()).toEqual(
      expect.arrayContaining(["nav-link", "text-fg-subtle", "underline"]),
    );
    wrapper.unmount();
  });
});
