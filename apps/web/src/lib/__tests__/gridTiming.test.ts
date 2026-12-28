import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  configureAnalytics,
  resetAnalytics,
} from "@teak/shared/telemetry/analytics";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  gridView,
  navigationKind,
  reportFirstGridPage,
  resetPageLoad,
  serverTimingProps,
  watchPageLoad,
} from "../gridTiming";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000/app" });
}

const captured = () => {
  const events: [string, Record<string, unknown>][] = [];
  configureAnalytics({
    capture: (event, properties) => events.push([event, properties ?? {}]),
  });
  return events;
};

afterEach(() => {
  resetAnalytics();
  resetPageLoad();
  window.history.replaceState(null, "", "/app");
});

describe("gridView", () => {
  test("names a folder, then a search, then the library view", () => {
    expect(gridView({ inFolder: true, searching: true, view: "all" })).toBe(
      "folder"
    );
    expect(gridView({ inFolder: false, searching: true, view: "all" })).toBe(
      "search"
    );
    expect(
      gridView({ inFolder: false, searching: false, view: "archive" })
    ).toBe("archive");
    expect(
      gridView({ inFolder: false, searching: false, view: undefined })
    ).toBe("all");
  });
});

describe("serverTimingProps", () => {
  test("keeps the page's timed parts and Cloudflare's wall time", () => {
    expect(
      serverTimingProps([
        { name: "auth", duration: 12.4 },
        { name: "api", duration: 30 },
        { name: "render", duration: 41.6 },
        { name: "cfWorker", duration: 480 },
        { name: "cfEdge", duration: 20 },
      ])
    ).toEqual({
      server_auth_ms: 12,
      server_render_ms: 42,
      server_cfworker_ms: 480,
    });
  });
});

describe("navigationKind", () => {
  test("keeps the three common kinds, and folds the rest", () => {
    expect(navigationKind("reload")).toBe("reload");
    expect(navigationKind("prerender")).toBe("other");
    expect(navigationKind(undefined)).toBe("other");
  });
});

describe("reportFirstGridPage", () => {
  it.live("sends one event per page load, after the grid paints", () =>
    Effect.gen(function* () {
      const events = captured();
      yield* Effect.forkScoped(watchPageLoad(), { startImmediately: true });
      yield* reportFirstGridPage({ cardCount: 12, view: "all" });
      yield* reportFirstGridPage({ cardCount: 30, view: "all" });
      expect(events).toHaveLength(1);
      const [name, properties] = events[0] ?? [];
      expect(name).toBe("grid_first_page_shown");
      expect(properties).toMatchObject({ card_count: 12, view: "all" });
      expect(typeof properties?.duration_ms).toBe("number");
      expect(typeof properties?.hidden).toBe("boolean");
    })
  );

  it.live("sends nothing when the load opened somewhere else first", () =>
    Effect.gen(function* () {
      const events = captured();
      window.history.replaceState(null, "", "/app/settings");
      yield* Effect.forkScoped(watchPageLoad(), { startImmediately: true });
      window.history.replaceState(null, "", "/app");
      yield* reportFirstGridPage({ cardCount: 3, view: "all" });
      yield* reportFirstGridPage({ cardCount: 3, view: "all" });
      expect(events).toEqual([]);
    })
  );

  it.live(
    "sends nothing before the load is watched (server render, tests)",
    () =>
      Effect.gen(function* () {
        const events = captured();
        yield* reportFirstGridPage({ cardCount: 3, view: "all" });
        expect(events).toEqual([]);
      })
  );
});
