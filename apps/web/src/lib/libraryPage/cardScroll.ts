/** How long the router may take to scroll after Back. */
const RESTORE_MS = 2000;
const INPUTS = ["wheel", "touchstart", "pointerdown"];

/**
 * Closing a card goes Back, and the router then scrolls to where the page was
 * when the card opened. The library was in use beside the card, so the page
 * stays where it is instead.
 *
 * The router has no option for this, and undoing its scroll afterwards can
 * come a frame late, so that one call is left out.
 */
export const makeCardScroll = () => {
  let openedAt = 0;
  let stop = () => {};
  return {
    opened: () => {
      stop();
      openedAt = window.scrollY;
    },
    /** Call just before Back. */
    closing: () => {
      stop();
      const at = openedAt;
      const { scrollTo } = window;
      const done = new AbortController();
      const timer = setTimeout(() => stop(), RESTORE_MS);
      stop = () => {
        stop = () => {};
        clearTimeout(timer);
        done.abort();
        window.scrollTo = scrollTo;
      };
      window.scrollTo = (...args: unknown[]) => {
        stop();
        if (typeof args[1] !== "number" || Math.abs(args[1] - at) >= 1) {
          Reflect.apply(scrollTo, window, args);
        }
      };
      for (const input of INPUTS) {
        window.addEventListener(input, () => stop(), {
          capture: true,
          passive: true,
          signal: done.signal,
        });
      }
    },
  };
};
