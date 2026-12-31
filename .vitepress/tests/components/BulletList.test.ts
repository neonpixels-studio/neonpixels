import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import BulletList from "@components/BulletList.vue";

function rowTexts(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll("li").map((row) => row.text());
}

describe("BulletList", () => {
  it("renders one row per item, in order", () => {
    const wrapper = mount(BulletList, { props: { items: ["one", "two"] } });
    expect(rowTexts(wrapper)).toEqual(["▸one", "▸two"]);
    wrapper.unmount();
  });

  it("renders the default slot instead of the items", () => {
    const wrapper = mount(BulletList, {
      props: { items: ["one"] },
      slots: { default: "<li>custom</li>" },
    });
    expect(rowTexts(wrapper)).toEqual(["custom"]);
    wrapper.unmount();
  });

  it("adds the caller's class to its own", () => {
    const wrapper = mount(BulletList, {
      props: { items: ["one"] },
      attrs: { class: "mb-2" },
    });
    expect(wrapper.classes()).toEqual(
      expect.arrayContaining(["list-none", "mb-2"]),
    );
    wrapper.unmount();
  });
});
