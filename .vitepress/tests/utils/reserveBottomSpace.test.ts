import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import {
  RESERVED_BOTTOM_PROPERTY,
  useReservedBottomSpace,
} from "@theme/utils/reserveBottomSpace";

// happy-dom does no layout, so both the measured height and the observer that
// reports changes to it are stood in for here.
let resize: () => void;
const observe = vi.fn();
const disconnect = vi.fn();

class ResizeObserverStub {
  constructor(callback: () => void) {
    resize = callback;
  }
  observe = observe;
  disconnect = disconnect;
}

function elementOfHeight(initialHeight: number) {
  const element = document.createElement("div");
  const size = { height: initialHeight };
  element.getBoundingClientRect = () => size as DOMRect;
  return { element, size };
}

function reservedSpace() {
  return document.documentElement.style.getPropertyValue(
    RESERVED_BOTTOM_PROPERTY,
  );
}

async function reserveFor(element: HTMLElement | null) {
  const elementRef = ref<HTMLElement | null>(null);
  const scope = effectScope();
  scope.run(() => useReservedBottomSpace(elementRef));
  elementRef.value = element;
  await nextTick();
  return { elementRef, scope };
}

describe("useReservedBottomSpace", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute("style");
  });

  it("publishes the element's height, rounded up to a whole pixel", async () => {
    const { element } = elementOfHeight(95.4);
    const { scope } = await reserveFor(element);
    expect(reservedSpace()).toBe("96px");
    expect(observe).toHaveBeenCalledWith(element, { box: "border-box" });
    scope.stop();
  });

  it("follows the element as it changes height", async () => {
    const { element, size } = elementOfHeight(96);
    const { scope } = await reserveFor(element);
    size.height = 170;
    resize();
    expect(reservedSpace()).toBe("170px");
    scope.stop();
  });

  it("releases the space and stops observing once the element is gone", async () => {
    const { element } = elementOfHeight(96);
    const { elementRef, scope } = await reserveFor(element);
    elementRef.value = null;
    await nextTick();
    expect(reservedSpace()).toBe("");
    expect(disconnect).toHaveBeenCalledOnce();
    scope.stop();
  });

  it("releases the space when its owner is disposed", async () => {
    const { element } = elementOfHeight(96);
    const { scope } = await reserveFor(element);
    scope.stop();
    expect(reservedSpace()).toBe("");
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
