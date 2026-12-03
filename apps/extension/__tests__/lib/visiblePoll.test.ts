import { describe, expect, test } from "bun:test";
import { startVisiblePoll } from "../../lib/visiblePoll";

const fakePage = (hidden: boolean) => {
  const target = new EventTarget();
  const page = {
    hidden,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    show: () => {
      page.hidden = false;
      target.dispatchEvent(new Event("visibilitychange"));
    },
    hide: () => {
      page.hidden = true;
      target.dispatchEvent(new Event("visibilitychange"));
    },
  };
  return page;
};

const fakeTimers = () => {
  const runs = new Map<number, () => void>();
  let next = 1;
  return {
    timers: {
      setInterval: (run: () => void) => {
        runs.set(next, run);
        return next++;
      },
      clearInterval: (id: number) => {
        runs.delete(id);
      },
    },
    elapse: () => {
      for (const run of runs.values()) {
        run();
      }
    },
    active: () => runs.size,
  };
};

describe("lib/visiblePoll", () => {
  test("ticks on each interval while the page is visible", () => {
    const page = fakePage(false);
    const clock = fakeTimers();
    let ticks = 0;
    startVisiblePoll(page, 15_000, () => ticks++, clock.timers);
    clock.elapse();
    clock.elapse();
    expect(ticks).toBe(2);
  });

  test("asks nothing while the tab is in the background", () => {
    const page = fakePage(true);
    const clock = fakeTimers();
    let ticks = 0;
    startVisiblePoll(page, 15_000, () => ticks++, clock.timers);
    for (let index = 0; index < 240; index++) {
      clock.elapse();
    }
    expect(ticks).toBe(0);
  });

  test("checks once as soon as the tab comes back, not when it leaves", () => {
    const page = fakePage(true);
    const clock = fakeTimers();
    let ticks = 0;
    startVisiblePoll(page, 15_000, () => ticks++, clock.timers);
    page.show();
    expect(ticks).toBe(1);
    page.hide();
    expect(ticks).toBe(1);
  });

  test("stopping clears the timer and the listener", () => {
    const page = fakePage(false);
    const clock = fakeTimers();
    let ticks = 0;
    const stop = startVisiblePoll(page, 15_000, () => ticks++, clock.timers);
    stop();
    clock.elapse();
    page.hide();
    page.show();
    expect(ticks).toBe(0);
    expect(clock.active()).toBe(0);
  });
});
