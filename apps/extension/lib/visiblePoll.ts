interface PollTimers {
  clearInterval: (id: number) => void;
  setInterval: (run: () => void, ms: number) => number;
}

/**
 * Runs `tick` every `intervalMs` while the page is visible, and once when it
 * becomes visible again. A tab in the background asks nothing, so an
 * inline-save site left open in a background tab doesn't call Teak's API
 * every few seconds all day. Returns a function that stops it.
 */
export function startVisiblePoll(
  doc: Pick<Document, "addEventListener" | "hidden" | "removeEventListener">,
  intervalMs: number,
  tick: () => void,
  timers: PollTimers = {
    setInterval: (run, ms) => window.setInterval(run, ms),
    clearInterval: (id) => window.clearInterval(id),
  }
): () => void {
  const timer = timers.setInterval(() => {
    if (!doc.hidden) {
      tick();
    }
  }, intervalMs);
  const onVisibilityChange = () => {
    if (!doc.hidden) {
      tick();
    }
  };
  doc.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    timers.clearInterval(timer);
    doc.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
