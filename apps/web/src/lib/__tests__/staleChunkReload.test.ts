import { describe, expect, test } from "bun:test";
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
    location: { reload: () => reloads++ },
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

describe("a code-split file missing after a deploy", () => {
  test("doesn't reload offline, where it would only show the browser's error", () => {
    const page = fakeWindow({ onLine: false });
    reloadOnStaleChunk(page.target, () => 1000);
    expect(page.failChunk()).toBe(false);
    expect(page.reloads()).toBe(0);
  });

  test("reloads the page once and stops Vite throwing", () => {
    const page = fakeWindow();
    reloadOnStaleChunk(page.target, () => 1000);
    expect(page.failChunk()).toBe(true);
    expect(page.reloads()).toBe(1);
  });

  test("holds back the page's other missing files while it reloads", () => {
    const page = fakeWindow();
    let time = 1000;
    reloadOnStaleChunk(page.target, () => time);
    expect(page.failChunk()).toBe(true);
    time += 30;
    expect(page.failChunk()).toBe(true);
    expect(page.reloads()).toBe(1);
  });

  test("doesn't reload again in a loop when the files are really gone", () => {
    const first = fakeWindow();
    let time = 1000;
    reloadOnStaleChunk(first.target, () => time);
    first.failChunk();
    const reloaded = fakeWindow({ stored: first.stored });
    reloadOnStaleChunk(reloaded.target, () => time);
    time += 2000;
    expect(reloaded.failChunk()).toBe(false);
    expect(reloaded.reloads()).toBe(0);
    time += 20_000;
    expect(reloaded.failChunk()).toBe(true);
    expect(reloaded.reloads()).toBe(1);
  });

  test("leaves the error to the page when storage is blocked, so it can't loop", () => {
    const page = fakeWindow({ storageBlocked: true });
    reloadOnStaleChunk(page.target, () => 1000);
    expect(page.failChunk()).toBe(false);
    expect(page.reloads()).toBe(0);
  });

  test("doesn't reload a page that is being left, whose loads were cut off", () => {
    const page = fakeWindow();
    let time = 1000;
    reloadOnStaleChunk(page.target, () => time);
    page.leave();
    expect(page.failChunk()).toBe(false);
    expect(page.reloads()).toBe(0);
    time += 10_000;
    expect(page.failChunk()).toBe(true);
    expect(page.reloads()).toBe(1);
  });
});
