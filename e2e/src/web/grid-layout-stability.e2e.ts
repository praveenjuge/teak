import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { answer } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { type Browser, pageIdle } from "../helpers/test";
import { expect, test } from "./fixtures";

interface ShiftWindow {
  __gridShift: number;
}

// Only cards a person can see: a card hidden until it is placed must show.
const visibleCardCount = (browser: Browser) =>
  browser.evaluate(
    () =>
      [
        ...document.querySelectorAll("[data-slot='card-grid'] [data-card-id]"),
      ].filter((card) => getComputedStyle(card).visibility === "visible").length
  );

// Cards the grid has loaded. The grid only mounts cards near the screen, so
// this reads the layout's item count (minus the add form) instead of the DOM.
const loadedCardCount = (browser: Browser) =>
  browser.evaluate(() => {
    const layout = document.querySelector(
      "[data-slot='card-grid'] [data-slot='masonry-layout']"
    );
    const items = Number(layout?.getAttribute("data-item-count") ?? 0);
    return layout?.querySelector("[data-masonry-key='add-form']")
      ? items - 1
      : items;
  });

test("scrolling the library shows more cards without shifting the layout", ({
  browser,
  screen,
  webAccount,
}) =>
  runSpec(
    Effect.gen(function* () {
      // The pack's first page, 200 cards: the grid loads at least 30 (the local
      // library may answer more at once) and more at each scroll to its end.
      yield* seedScenario(webAccount, "ordering");
      yield* Effect.promise(() =>
        browser.addInitScript(() => {
          const target = window as unknown as ShiftWindow;
          target.__gridShift = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as unknown as {
              hadRecentInput: boolean;
              value: number;
            }[]) {
              if (!entry.hadRecentInput) {
                target.__gridShift += entry.value;
              }
            }
          }).observe({ buffered: true, type: "layout-shift" });
        })
      );

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Everything")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect.poll(() => loadedCardCount(browser)).toBeGreaterThanOrEqual(30)
      );
      yield* Effect.promise(() =>
        expect.poll(() => visibleCardCount(browser)).toBeGreaterThan(0)
      );

      for (const shown of [60, 90]) {
        // Each time to the last card drawn by then: cards that have just come
        // may not be on the page yet, and the end is below them.
        yield* Effect.promise(() =>
          expect
            .poll(async () => {
              await browser.evaluate(() => {
                const cards = document.querySelectorAll(
                  "[data-slot='card-grid'] [data-card-id]"
                );
                cards[cards.length - 1]?.scrollIntoView({ block: "end" });
                return cards.length;
              });
              return loadedCardCount(browser);
            })
            .toBeGreaterThanOrEqual(shown)
        );
        yield* Effect.promise(() =>
          expect.poll(() => visibleCardCount(browser)).toBeGreaterThan(0)
        );
      }

      const shift = yield* Effect.promise(() =>
        browser.evaluate(
          () =>
            new Promise<number>((resolve) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  resolve((window as unknown as ShiftWindow).__gridShift)
                )
              );
            })
        )
      );
      expect(shift).toBeLessThan(0.01);

      // Return to a distant tile by keyboard after its contents have left the viewport.
      const first = browser
        .locator("[data-slot='card-grid'] [data-card-id]")
        .first();
      yield* Effect.promise(() => first.press("Enter"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeVisible()
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeHidden()
      );
      yield* Effect.promise(() => expect(first).toBeFocused());
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.evaluate(() => {
              const box = document
                .querySelector("[data-slot='card-grid'] [data-card-id]")
                ?.getBoundingClientRect();
              return Boolean(box && box.bottom > 0 && box.top < innerHeight);
            })
          )
          .toBe(true)
      );
    })
  ));

interface MoveWindow {
  __moves: string[];
}

/** Notes every card that changes place in the grid while it's on the screen. */
const watchMoves = (browser: Browser) =>
  Effect.promise(() =>
    browser.evaluate(() => {
      const page = window as unknown as MoveWindow;
      page.__moves = [];
      let before = new Map<string, string>();
      const look = () => {
        // The last thing before the frame is drawn, after all it changed.
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
          const grid = document.querySelector("[data-slot='masonry-layout']");
          const box = grid?.getBoundingClientRect();
          const now = new Map<string, string>();
          for (const cell of grid?.children ?? []) {
            const { bottom, height, left, top } = cell.getBoundingClientRect();
            const key = cell.getAttribute("data-masonry-key") ?? "";
            if (
              !box ||
              top > innerHeight ||
              bottom < 0 ||
              getComputedStyle(cell).visibility === "hidden"
            ) {
              continue;
            }
            const place = [left - box.left, top - box.top, height]
              .map(Math.round)
              .join(" ");
            now.set(key, place);
            const was = before.get(key);
            if (was && was !== place) {
              page.__moves.push(`${key}: ${was} to ${place}`);
            }
          }
          before = now;
          requestAnimationFrame(look);
        };
        port2.postMessage(null);
      };
      requestAnimationFrame(look);
      return null;
    })
  );

/** Waits until no card glides to its place. */
const gridAtRest = (browser: Browser) =>
  Effect.gen(function* () {
    yield* pageIdle(browser);
    yield* Effect.promise(() =>
      expect
        .poll(() =>
          browser.evaluate(
            () =>
              document
                .querySelector("[data-slot='masonry-layout']")
                ?.getAnimations({ subtree: true }).length ?? null
          )
        )
        .toBe(0)
    );
  });

/** Scrolls by `step` in every frame, `distance` in all. */
const scrollFast = (browser: Browser, distance: number, step: number) =>
  Effect.promise(() =>
    browser.evaluate(
      async ([far, by]) => {
        for (let gone = 0; gone < Math.abs(far); gone += Math.abs(by)) {
          window.scrollBy(0, by);
          await new Promise(requestAnimationFrame);
        }
        // The frames in which a late card would still move the others.
        for (let frame = 0; frame < 30; frame += 1) {
          await new Promise(requestAnimationFrame);
        }
        return null;
      },
      [distance, step] as const
    )
  );

test("no picture card on the screen moves while scrolling", ({
  browser,
  screen,
  webAccount,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* seedScenario(webAccount, "ordering");
      const sizes = [
        [300, 400],
        [1600, 900],
        [1000, 1000],
        [900, 1100],
        [1200, 800],
      ] as const;
      // Pictures of many shapes, by id: the page reads a card more than once,
      // from the changes and, while one is being processed, from the list.
      for (const path of ["/v1/cards/changes*", "/v1/cards/library*"]) {
        yield* answer(browser, "GET", path, (body) => ({
          ...body,
          items: (body.items as { id: string }[]).map((card) => {
            const shape = card.id.charCodeAt(card.id.length - 2) % 7;
            const [fileWidth, fileHeight] = sizes[shape] ?? [];
            return fileWidth && fileHeight
              ? { ...card, fileHeight, fileWidth, type: "image" }
              : card;
          }),
        }));
      }
      yield* gotoApp(browser, "/favorites");
      yield* Effect.promise(() =>
        screen.getByRole("link", "Everything").first().click()
      );
      // Not the server's own first cards any more.
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.evaluate(
              () =>
                document.querySelectorAll("[data-masonry-key] .media-surface")
                  .length
            )
          )
          .toBeGreaterThan(5)
      );
      yield* gridAtRest(browser);

      const moves = () =>
        Effect.promise(() =>
          browser.evaluate(() => (window as unknown as MoveWindow).__moves)
        );
      yield* watchMoves(browser);
      for (const step of [120, -400, 700]) {
        yield* scrollFast(browser, step < 0 ? -20_000 : 6000, step);
        expect(yield* moves()).toEqual([]);
      }

      // In another width, the cards further up are measured before they show.
      yield* Effect.promise(() =>
        browser.setViewport({ height: 800, width: 1100 })
      );
      yield* gridAtRest(browser);
      yield* watchMoves(browser);
      yield* scrollFast(browser, -20_000, -300);
      expect(yield* moves()).toEqual([]);
    })
  ));
