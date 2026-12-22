import * as Atom from "effect/reactivity/Atom";

/**
 * Whether the page is still waiting for the server to stream its screen's
 * answers. It shows its skeleton until then, and reads nothing itself.
 */
export const screenPendingAtom = Atom.make(false).pipe(Atom.keepAlive);

/** What the page's own script says once it holds the screen's answers. */
export const SCREEN_ARRIVED = "teak:screen";

declare global {
  interface Window {
    /**
     * Set once the app runs: the page's script then leaves the streamed
     * screen for the app to draw, instead of putting its HTML in the page.
     */
    __teakRunning?: true;
  }
}
