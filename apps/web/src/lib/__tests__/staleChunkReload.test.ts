import { describe, expect } from "bun:test";
import { it, TestClock } from "@teak/shared/testing/effectTest";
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
    removeEventListener: events.removeEventListener.bind(events),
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

const START = Date.parse("2026-12-22T00:00:00Z");
/** Past the wait that tells a reload from a page being left. */
const reloaded = TestClock.adjust("100 millis");

describe("a code-split file missing after a deploy", () => {
  it.effect(
    "doesn't reload offline, where it would only show the browser's error",
    () =>
      Effect.gen(function* () {
        const page = fakeWindow({ onLine: false });
        yield* reloadOnStaleChunk(page.target);
        expect(page.failChunk()).toBe(false);
        yield* reloaded;
        expect(page.reloads()).toBe(0);
      })
  );

  it.effect("reloads the page once and stops Vite throwing", () =>
    Effect.gen(function* () {
      const page = fakeWindow();
      yield* reloadOnStaleChunk(page.target);
      expect(page.failChunk()).toBe(true);
      expect(page.reloads()).toBe(0);
      yield* reloaded;
      expect(page.reloads()).toBe(1);
    })
  );

  it.effect("holds back the page's other missing files while it reloads", () =>
    Effect.gen(function* () {
      const page = fakeWindow();
      yield* reloadOnStaleChunk(page.target);
      expect(page.failChunk()).toBe(true);
      yield* TestClock.adjust("30 millis");
      expect(page.failChunk()).toBe(true);
      yield* reloaded;
      expect(page.failChunk()).toBe(true);
      yield* reloaded;
      expect(page.reloads()).toBe(1);
    })
  );

  it.effect(
    "doesn't reload again in a loop when the files are really gone",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const first = fakeWindow();
        yield* reloadOnStaleChunk(first.target);
        first.failChunk();
        yield* reloaded;
        const next = fakeWindow({ stored: first.stored });
        yield* reloadOnStaleChunk(next.target);
        yield* TestClock.adjust("2 seconds");
        expect(next.failChunk()).toBe(false);
        yield* reloaded;
        expect(next.reloads()).toBe(0);
        yield* TestClock.adjust("20 seconds");
        expect(next.failChunk()).toBe(true);
        yield* reloaded;
        expect(next.reloads()).toBe(1);
      })
  );

  it.effect(
    "leaves the error to the page when storage is blocked, so it can't loop",
    () =>
      Effect.gen(function* () {
        const page = fakeWindow({ storageBlocked: true });
        yield* reloadOnStaleChunk(page.target);
        expect(page.failChunk()).toBe(false);
        yield* reloaded;
        expect(page.reloads()).toBe(0);
      })
  );

  it.effect(
    "doesn't reload a page that is being left, whose loads were cut off",
    () =>
      Effect.gen(function* () {
        const page = fakeWindow();
        yield* reloadOnStaleChunk(page.target);
        page.leave();
        expect(page.failChunk()).toBe(false);
        yield* reloaded;
        expect(page.reloads()).toBe(0);
        yield* TestClock.adjust("10 seconds");
        expect(page.failChunk()).toBe(true);
        yield* reloaded;
        expect(page.reloads()).toBe(1);
      })
  );

  it.effect(
    "doesn't reload when Safari reports the cut-off files before the leave",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const page = fakeWindow();
        yield* reloadOnStaleChunk(page.target);
        expect(page.failChunk()).toBe(true);
        yield* TestClock.adjust("50 millis");
        page.leave();
        yield* TestClock.adjust("1 second");
        expect(page.reloads()).toBe(0);
        // The page it goes to may still need a reload of its own.
        const next = fakeWindow({ stored: page.stored });
        yield* reloadOnStaleChunk(next.target);
        expect(next.failChunk()).toBe(true);
        yield* reloaded;
        expect(next.reloads()).toBe(1);
        // Only a leave that was cancelled gets this far.
        yield* TestClock.adjust("5 seconds");
        expect(page.reloads()).toBe(1);
      })
  );
});
