import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { ServerTimings, timed } from "../serverTiming";

describe("ServerTimings", () => {
  test("lists each part with its duration and description", () => {
    const timings = new ServerTimings(0);
    timings.record("auth", 12.4);
    timings.record("api", 30, "/v1/cards/library");
    expect(timings.header()).toBe(
      'auth;dur=12, api;dur=30;desc="/v1/cards/library"'
    );
  });

  test("numbers a part used again", () => {
    const timings = new ServerTimings(0);
    timings.record("api", 1);
    timings.record("api", 2);
    timings.record("api", 3);
    expect(timings.entries.map((entry) => entry.name)).toEqual([
      "api",
      "api2",
      "api3",
    ]);
  });

  test("measures from a mark", () => {
    const timings = new ServerTimings(Date.now() - 50);
    timings.since("app", "start");
    timings.since("never", "missing");
    expect(timings.entries).toHaveLength(1);
    expect(timings.entries[0]?.dur).toBeGreaterThanOrEqual(50);
  });

  test("escapes quotes and drops control characters in a description", () => {
    const timings = new ServerTimings(0);
    timings.record("api", -3, 'a"b\\c\nd');
    expect(timings.header()).toBe('api;dur=0;desc="a\\"b\\\\c d"');
  });

  test("has no header when nothing was timed", () => {
    expect(new ServerTimings(0).header()).toBeUndefined();
  });
});

describe("timed", () => {
  test("outside a request it runs the effect unchanged", () => {
    expect(Effect.runSync(timed("data")(Effect.succeed(7)))).toBe(7);
  });
});
