import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import BulletListItem from "@components/BulletListItem.vue";

describe("BulletListItem", () => {
  it("renders the marker before the slot content", () => {
    const wrapper = mount(BulletListItem, { slots: { default: "content" } });
    expect(wrapper.element.tagName).toBe("LI");
    expect(wrapper.text()).toBe("▸content");
    wrapper.unmount();
  });

  it("puts the caller's attributes on the list item", () => {
    const wrapper = mount(BulletListItem, {
      attrs: { "data-contact-field": "email" },
    });
    expect(wrapper.attributes("data-contact-field")).toBe("email");
    wrapper.unmount();
  });
});
