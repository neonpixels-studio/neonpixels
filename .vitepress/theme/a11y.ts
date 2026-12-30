// Single source of truth for the primary-content landmark id, shared by the
// skip link (rendered once in AppLayout) and the <main> each page view exposes
// (the home page and the 404 page), so the bypass target and its destination
// can never drift apart (WCAG 2.4.1 bypass-blocks).
export const MAIN_CONTENT_ID = "main-content";

// A keyboard click has no press count, except in Firefox, which reports one and
// leaves the pointer type empty instead.
function isKeyboardClick(event: MouseEvent) {
  return event.detail === 0 || (event as PointerEvent).pointerType === "";
}

// VitePress's router intercepts same-page hash links (capture phase) and only
// scrolls, never moving focus, so the next Tab would carry on from the link
// instead of the section it points at. Bind this to `@click` on a hash link
// whose target has tabindex="-1". preventScroll leaves all scrolling to the
// router, which honours smooth scrolling and reduced motion. The ring is asked
// for only on keyboard activation: left to its own heuristic, Safari rings the
// target after a mouse click on a header link. Returns false only when the click
// opens the link elsewhere.
export function focusHashTarget(event: MouseEvent) {
  // A modified or non-primary click opens the link elsewhere, so focus stays.
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  const { hash } = event.currentTarget as HTMLAnchorElement;
  const target = document.getElementById(hash.slice(1));
  // Fail loud: a link whose target is missing should show up in the console.
  if (!target) {
    console.warn(`hash link: no ${hash} target on this route`);
    return true;
  }
  target.focus({ preventScroll: true, focusVisible: isKeyboardClick(event) });
  return true;
}
