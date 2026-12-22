import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { reloadOnStaleChunk } from "../staleChunkReload";

function fakeWindow({
  storageBlocked = false,
  stored = new Map<string, string>(),
  onLine = true,
} = {}) {
  const events = new EventTarget();
  let reloads = 0;
  const target = {
    addEventListener: events.addEventListener.bind(events),
    location: {
      reload: () => {
        reloads += 1;
        events.dispatchEvent(new Event("beforeunload"));
      },
    },
    navigator: { onLine },
    sessionStorage: {
      getItem: (key: string) => {
        if (storageBlocked) {
          throw new DOMException("blocked", "SecurityError");
        }
        return stored.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (storageBlocked) {
          throw new DOMException("blocked", "SecurityError");
        }
        stored.set(key, value);
      },
    },
  } as unknown as Window;
  const failChunk = () => {
    const event = new Event("vite:preloadError", { cancelable: true });
    events.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const leave = () => events.dispatchEvent(new Event("beforeunload"));
  return { failChunk, leave, reloads: () => reloads, stored, target };
}

/** Waits that pass at once, moving `clock` on; `during` runs in each. */
const passing =
  (clock: { time: number }, during: (wait: number) => void = () => undefined) =>
  (ms: number) =>
    Effect.sync(() => {
      clock.time += ms;
      during(ms);
    });
const watch = (
  page: ReturnType<typeof fakeWindow>,
  clock = { time: 1000 },
  during?: (wait: number) => void
) => {
  reloadOnStaleChunk(page.target, () => clock.time, passing(clock, during));
  return clock;
};

describe("a code-split file missing after a deploy", () => {
  test("doesn't reload offline, where it would only show the browser's error", () => {
    const page = fakeWindow({ onLine: false });
    watch(page);
    expect(page.failChunk()).toBe(false);
    expect(page.reloads()).toBe(0);
  });

  test("reloads the page once and stops Vite throwing", () => {
    const page = fakeWindow();
    watch(page);
    expect(page.failChunk()).toBe(true);
    expect(page.reloads()).toBe(1);
  });

  test("holds back the page's other missing files while it reloads", () => {
    const page = fakeWindow();
    const clock = watch(page);
    expect(page.failChunk()).toBe(true);
    clock.time += 30;
    expect(page.failChunk()).toBe(true);
    expect(page.reloads()).toBe(1);
  });

  test("doesn't reload again in a loop when the files are really gone", () => {
    const first = fakeWindow();
    const clock = watch(first);
    first.failChunk();
    const reloaded = fakeWindow({ stored: first.stored });
    watch(reloaded, clock);
    clock.time += 2000;
    expect(reloaded.failChunk()).toBe(false);
    expect(reloaded.reloads()).toBe(0);
    clock.time += 20_000;
    expect(reloaded.failChunk()).toBe(true);
    expect(reloaded.reloads()).toBe(1);
  });

  test("leaves the error to the page when storage is blocked, so it can't loop", () => {
    const page = fakeWindow({ storageBlocked: true });
    watch(page);
    expect(page.failChunk()).toBe(false);
    expect(page.reloads()).toBe(0);
  });

  test("doesn't reload a page that is being left, whose loads were cut off", () => {
    const page = fakeWindow();
    const clock = watch(page);
    page.leave();
    expect(page.failChunk()).toBe(false);
    expect(page.reloads()).toBe(0);
    clock.time += 10_000;
    expect(page.failChunk()).toBe(true);
    expect(page.reloads()).toBe(1);
  });

  test("doesn't reload when Safari reports the cut-off files before the leave", () => {
    const page = fakeWindow();
    const waits: number[] = [];
    let reloadsWhileLeaving = 0;
    watch(page, undefined, (wait) => {
      waits.push(wait);
      if (waits.length === 1) {
        page.leave();
      } else {
        reloadsWhileLeaving = page.reloads();
        // The page it goes to may still need a reload of its own.
        const next = fakeWindow({ stored: page.stored });
        watch(next);
        next.failChunk();
        expect(next.reloads()).toBe(1);
      }
    });
    expect(page.failChunk()).toBe(true);
    expect(waits).toEqual([100, 5000]);
    expect(reloadsWhileLeaving).toBe(0);
    // Only a leave that was cancelled gets this far.
    expect(page.reloads()).toBe(1);
  });
});
