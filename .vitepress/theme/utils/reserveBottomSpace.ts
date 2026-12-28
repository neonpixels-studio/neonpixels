import { watch, type Ref } from "vue";

// Read by style.css to pad the end of the page and keep focus scrolling clear
// of whatever is fixed to the bottom of the viewport.
export const RESERVED_BOTTOM_PROPERTY = "--reserved-bottom-space";

// Set through the CSSOM, which the site's CSP allows (a style attribute in the
// markup would be blocked).
function publishHeight(element: HTMLElement) {
  const height = Math.ceil(element.getBoundingClientRect().height);
  document.documentElement.style.setProperty(
    RESERVED_BOTTOM_PROPERTY,
    `${height}px`,
  );
}

function trackHeight(element: HTMLElement) {
  publishHeight(element);
  // Covers text wrapping, window resizes and late font loads alike.
  const observer = new ResizeObserver(() => publishHeight(element));
  observer.observe(element, { box: "border-box" });
  return () => {
    observer.disconnect();
    document.documentElement.style.removeProperty(RESERVED_BOTTOM_PROPERTY);
  };
}

export function useReservedBottomSpace(
  elementRef: Readonly<Ref<HTMLElement | null>>,
) {
  watch(
    elementRef,
    (element, _previousElement, onCleanup) => {
      if (!element) {
        return;
      }
      onCleanup(trackHeight(element));
    },
    { flush: "post" },
  );
}
