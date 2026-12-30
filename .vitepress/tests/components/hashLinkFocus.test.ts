import { describe, it, expect, vi, afterEach } from "vitest";
import { mount, enableAutoUnmount } from "@vue/test-utils";
import NeonPixelsPage from "@components/NeonPixelsPage.vue";
import { PROJECTS } from "@theme/data/projects";

const SECTION_HREFS = ["#projects", "#about", "#contact"];
const PILL_HREFS = PROJECTS.map((project) => `#${project.id}`);
const MOUSE_CLICK = { detail: 1, pointerType: "mouse" };
const MENU_TOGGLE_SELECTOR = 'button[aria-controls="mobile-menu"]';

enableAutoUnmount(afterEach);
afterEach(() => {
  vi.restoreAllMocks();
});

function mountPage() {
  return mount(NeonPixelsPage, { attachTo: document.body });
}

function targetOf(href: string) {
  return document.querySelector<HTMLElement>(href)!;
}

async function expectFocusMoved(
  wrapper: ReturnType<typeof mountPage>,
  selector: string,
  href: string,
) {
  const target = targetOf(href);
  const focus = vi.spyOn(target, "focus");
  await wrapper.get(selector).trigger("click", MOUSE_CLICK);

  // happy-dom focuses anything, so pin the attribute a real browser needs.
  expect(target.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(target);
  // The router owns scrolling, so focusing must not scroll on its own.
  expect(focus).toHaveBeenCalledWith({
    preventScroll: true,
    focusVisible: false,
  });
}

describe("in-page hash link focus", () => {
  it.each(SECTION_HREFS)(
    "moves focus to the target of the %s header link",
    async (href) => {
      const wrapper = mountPage();
      await expectFocusMoved(wrapper, `nav > a[href="${href}"]`, href);
    },
  );

  it.each(SECTION_HREFS)(
    "moves focus to the target of the %s mobile menu link and closes the menu",
    async (href) => {
      const wrapper = mountPage();
      await wrapper.get(MENU_TOGGLE_SELECTOR).trigger("click");
      await expectFocusMoved(wrapper, `#mobile-menu a[href="${href}"]`, href);
      expect(wrapper.find("#mobile-menu").exists()).toBe(false);
    },
  );

  it.each(PILL_HREFS)(
    "moves focus to the target of the %s hero pill",
    async (href) => {
      const wrapper = mountPage();
      await expectFocusMoved(wrapper, `a.pill[href="${href}"]`, href);
    },
  );

  it.each([
    { detail: 0, pointerType: "" },
    // Firefox reports a press count for a keyboard click.
    { detail: 1, pointerType: "" },
  ])("asks for a focus ring on a keyboard click with %o", async (click) => {
    const wrapper = mountPage();
    const focus = vi.spyOn(targetOf("#about"), "focus");
    await wrapper.get('nav > a[href="#about"]').trigger("click", click);

    expect(focus).toHaveBeenCalledWith({
      preventScroll: true,
      focusVisible: true,
    });
  });

  it.each([
    { button: 1 },
    { metaKey: true },
    { ctrlKey: true },
    { shiftKey: true },
    { altKey: true },
  ])("leaves focus alone on a click with %o", async (modifier) => {
    const wrapper = mountPage();
    const focus = vi.spyOn(targetOf("#about"), "focus");
    await wrapper.get('nav > a[href="#about"]').trigger("click", modifier);

    expect(focus).not.toHaveBeenCalled();
  });

  it("keeps the menu open on a modified click on a menu link", async () => {
    const wrapper = mountPage();
    await wrapper.get(MENU_TOGGLE_SELECTOR).trigger("click");
    await wrapper
      .get('#mobile-menu a[href="#about"]')
      .trigger("click", { metaKey: true });

    expect(wrapper.find("#mobile-menu").exists()).toBe(true);
  });

  it("warns and moves no focus when the target is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wrapper = mountPage();
    targetOf("#about").remove();
    const activeBefore = document.activeElement;
    await wrapper.get('nav > a[href="#about"]').trigger("click");

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("#about"));
    expect(document.activeElement).toBe(activeBefore);
  });
});
