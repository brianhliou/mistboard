// Homepage reads that no first view needs wait for the page to paint, so on a
// slow phone link they do not share the wire with the HTML, CSS and entry
// script (2026-12-04: on Slow 4G the broadcast index alone was ~400 KB).

type IdleWindow = {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
};

/** Run `task` once the browser is idle after the first paint, at most
 *  `timeoutMs` later. Without requestIdleCallback (Safari), after the next
 *  frame has painted. */
export function afterFirstPaint(task: () => void, timeoutMs = 2_000): void {
  const idle = (globalThis as IdleWindow).requestIdleCallback;
  if (typeof idle === 'function') {
    idle(() => task(), { timeout: timeoutMs });
    return;
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(task, 0));
    return;
  }
  setTimeout(task, 0);
}

/** Run `task` when `el` comes within `margin` of the viewport, and never
 *  before the first paint. Without IntersectionObserver, after the first paint. */
export function whenNearViewport(el: Element, task: () => void, margin = '600px'): void {
  if (typeof IntersectionObserver !== 'function') {
    afterFirstPaint(task);
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      afterFirstPaint(task);
    },
    { rootMargin: margin },
  );
  observer.observe(el);
}
