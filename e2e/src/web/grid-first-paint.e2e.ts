import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { type Browser, pageIdle, type Screen } from "../helpers/test";
import { expect, test } from "./fixtures";

interface Seen {
  /** Every place each cell on the screen was drawn in, in order. */
  readonly places: Record<string, string[]>;
  /** Pictures told to load again, which show blank meanwhile. */
  reloads: number;
  /** Cells drawn by more than one element, whose pictures load again. */
  readonly redrawn: string[];
}

interface WatchWindow {
  __firstPaint: { cells: Map<string, Element>; seen: Seen };
}

/** Notes where each cell is in every frame drawn, from a page's first one. */
const watchFrames = (browser: Browser) =>
  browser.addInitScript(() => {
    const page = window as unknown as WatchWindow;
    page.__firstPaint = {
      cells: new Map(),
      seen: { places: {}, redrawn: [], reloads: 0 },
    };
    new MutationObserver((changes) => {
      page.__firstPaint.seen.reloads += changes.filter(
        ({ target }) =>
          target instanceof HTMLImageElement &&
          target.closest("[data-masonry-key]")
      ).length;
    }).observe(document, {
      attributeFilter: ["sizes", "src", "srcset"],
      subtree: true,
    });
    const look = () => {
      // The last thing before the frame is drawn, after all it changed.
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        const { cells, seen } = page.__firstPaint;
        for (const cell of document.querySelectorAll("[data-masonry-key]")) {
          const { height, left, top, width } = cell.getBoundingClientRect();
          if (top > innerHeight) {
            continue;
          }
          const key = cell.getAttribute("data-masonry-key") ?? "";
          const place =
            getComputedStyle(cell).visibility === "hidden"
              ? "hidden"
              : [left, top, width, height].map(Math.round).join(" ");
          // Not there yet is fine. Gone again, or somewhere else, isn't.
          if (place === "hidden" && !seen.places[key]) {
            continue;
          }
          seen.places[key] ??= [];
          if (seen.places[key].at(-1) !== place) {
            seen.places[key].push(place);
          }
          if ((cells.get(key) ?? cell) !== cell) {
            seen.redrawn.push(key);
          }
          cells.set(key, cell);
        }
        requestAnimationFrame(look);
      };
      port2.postMessage(null);
    };
    requestAnimationFrame(look);
  });

/** Each cell was drawn once, where it stays. */
const expectSettledAtOnce = (browser: Browser) =>
  Effect.gen(function* () {
    // The page can be idle while it still waits for the cards.
    yield* Effect.promise(() =>
      expect(
        browser.locator("[data-slot='card-grid'] [data-card-id]").first()
      ).toBeVisible()
    );
    yield* pageIdle(browser);
    const seen = JSON.parse(
      yield* Effect.promise(() =>
        browser.evaluate(() =>
          JSON.stringify((window as unknown as WatchWindow).__firstPaint.seen)
        )
      )
    ) as Seen;
    const places = Object.entries(seen.places);
    expect(places.length).toBeGreaterThan(4);
    // Cards of one height would look right in plain rows too.
    const heights = places.map(([, [first]]) => first?.split(" ").at(-1));
    expect(new Set(heights).size).toBeGreaterThan(2);
    expect(places.filter(([, { length }]) => length > 1)).toEqual([]);
    expect(seen.redrawn).toEqual([]);
    expect(seen.reloads).toBe(0);
  });

const expectLibrary = (screen: Screen) =>
  Effect.promise(() =>
    expect(screen.getByRole("heading", "Everything")).toBeVisible()
  );

test("a reload draws every card in its place from the first frame", ({
  browser,
  screen,
  webAccount,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* seedScenario(webAccount, "ordering");
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => watchFrames(browser));
      for (const [width, height] of [
        [1280, 800],
        [1700, 1000],
        [390, 844],
      ] as const) {
        yield* Effect.promise(() => browser.setViewport({ height, width }));
        yield* reloadApp(browser);
        yield* expectLibrary(screen);
        yield* expectSettledAtOnce(browser);
      }
    })
  ));

test("a reload is scrolled to where it was from the first frame", ({
  browser,
  webAccount,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* seedScenario(webAccount, "ordering");
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => watchFrames(browser));
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          window.scrollTo(0, 400);
          return null;
        })
      );
      yield* pageIdle(browser);
      yield* reloadApp(browser);
      yield* expectSettledAtOnce(browser);
      expect(
        yield* Effect.promise(() => browser.evaluate(() => window.scrollY))
      ).toBe(400);
    })
  ));

test("coming to the library from Settings draws every card in its place", ({
  browser,
  screen,
  webAccount,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* seedScenario(webAccount, "ordering");
      yield* Effect.promise(() => watchFrames(browser));
      yield* gotoApp(browser, "/settings");
      yield* Effect.promise(() =>
        screen.getByRole("link", "Everything").first().click()
      );
      yield* expectLibrary(screen);
      yield* expectSettledAtOnce(browser);
    })
  ));
