import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { type Browser, pageIdle } from "../helpers/test";
import { editNote } from "./editor-library";
import { expect, test } from "./fixtures";

interface Frame {
  /** How many cards on the screen are on their way to a new place. */
  gliding: number;
  /** How tall the grid is. */
  height: number;
  /** Where the watched card is on the screen, or null without it. */
  top: number | null;
}

interface WatchWindow {
  __frames: Frame[];
  __watching: boolean;
}

/** Notes, in every frame the page draws, where the cards are. */
const watch = (browser: Browser, id: string) =>
  browser.evaluate((watched) => {
    const page = window as unknown as WatchWindow;
    page.__frames = [];
    page.__watching = true;
    const look = () => {
      // The last thing before the frame is drawn, after all it changed.
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        const frame: Frame = { gliding: 0, height: 0, top: null };
        frame.height =
          document
            .querySelector("[data-slot='masonry-layout']")
            ?.getBoundingClientRect().height ?? 0;
        frame.top =
          document
            .querySelector(
              `[data-slot='card-grid'] [data-card-id="${watched}"]`
            )
            ?.getBoundingClientRect().top ?? null;
        for (const cell of document.querySelectorAll("[data-masonry-key]")) {
          const { bottom, top } = cell.getBoundingClientRect();
          const { translate } = getComputedStyle(cell);
          if (bottom > 0 && top < innerHeight && translate !== "none") {
            frame.gliding += 1;
          }
        }
        page.__frames.push(frame);
        if (page.__watching) {
          requestAnimationFrame(look);
        }
      };
      port2.postMessage(null);
    };
    look();
    return null;
  }, id);

/** Waits until everything has stopped moving. */
const still = (browser: Browser) =>
  Effect.gen(function* () {
    yield* pageIdle(browser);
    yield* Effect.promise(() =>
      expect
        .poll(() =>
          browser.evaluate(
            () =>
              document
                .getAnimations()
                .filter(({ playState }) => playState === "running").length
          )
        )
        .toBe(0)
    );
  });

/** Every frame since `watch`, once the page is still. */
const watched = (browser: Browser) =>
  Effect.gen(function* () {
    yield* still(browser);
    const frames = yield* Effect.promise(() =>
      browser.evaluate(() => {
        const page = window as unknown as WatchWindow;
        page.__watching = false;
        return JSON.stringify(page.__frames);
      })
    );
    return JSON.parse(frames) as Frame[];
  });

/**
 * The card stayed at one height on the screen, and the grid resized once, then
 * at most once more: cards far off the screen are measured a frame later.
 */
const expectSteady = (frames: Frame[]) => {
  const tops = frames.map(({ top }) => Math.round(top ?? Number.NaN));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2);
  const heights = frames
    .map(({ height }) => Math.round(height))
    .filter((height, index, all) => height !== all[index - 1]);
  expect(heights.length).toBeLessThanOrEqual(3);
};

/** Cards were drawn on their way, not only where they began and ended. */
const expectGlide = (frames: Frame[]) => {
  expect(Math.max(...frames.map(({ gliding }) => gliding))).toBeGreaterThan(1);
};

test("the grid moves smoothly as a card opens and closes beside it", ({
  browser,
  library,
  screen,
  webAccount,
}) =>
  runSpec(
    Effect.gen(function* () {
      const words = "a garden path through the old town ".repeat(20);
      // One by one: cards saved in the same moment can change places as the
      // page loads.
      const ids = yield* Effect.forEach(
        Array.from({ length: 25 }, (_, index) => index),
        (index) =>
          library.create(
            `Card ${index} ${words.slice(0, 20 + ((index * 137) % 600))}`
          )
      );
      yield* seedScenario(webAccount, "ordering");
      yield* gotoApp(browser, "/");
      const cards = "[data-slot='card-grid'] [data-card-id]";
      yield* Effect.promise(() =>
        expect(browser.locator(cards).first()).toBeVisible()
      );
      const scrollBy = (by: number) =>
        Effect.promise(() =>
          browser.evaluate((top) => {
            window.scrollBy(0, top);
            return null;
          }, by)
        );
      const scrolled = () => browser.evaluate(() => Math.round(window.scrollY));
      // The account's sample cards come above or below these, so the page is
      // scrolled to the card, not by a fixed distance.
      const id = ids[5] ?? "";
      const tile = browser.locator(
        `[data-slot='card-grid'] [data-card-id="${id}"]`
      );
      yield* Effect.promise(() => expect(tile).toBeVisible());
      yield* Effect.promise(() =>
        browser.evaluate((picked) => {
          const card = document.querySelector(
            `[data-slot='card-grid'] [data-card-id="${picked}"]`
          );
          window.scrollBy(0, (card?.getBoundingClientRect().top ?? 0) - 300);
          return null;
        }, id)
      );
      // Near the end, the grid shows its next cards.
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.evaluate(() =>
              Number(
                document
                  .querySelector("[data-slot='masonry-layout']")
                  ?.getAttribute("data-item-count")
              )
            )
          )
          .toBeGreaterThan(40)
      );
      yield* still(browser);
      const start = yield* Effect.promise(scrolled);
      expect(start).toBeGreaterThan(300);
      const panel = screen.getByRole("dialog");
      const editor = panel.getByRole("textbox", "Markdown content");
      const open = Effect.gen(function* () {
        yield* Effect.promise(() => watch(browser, id));
        yield* Effect.promise(() => tile.click());
        yield* Effect.promise(() => expect(editor).toBeVisible());
        return yield* watched(browser);
      });
      const close = Effect.gen(function* () {
        yield* Effect.promise(() => watch(browser, id));
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() => expect(panel).toBeHidden());
        yield* Effect.promise(() => expect(tile).toBeFocused());
        return yield* watched(browser);
      });

      const places = () =>
        browser.evaluate(() =>
          [...document.querySelectorAll("[data-masonry-key]")].map((cell) => {
            const { left, top } = cell.getBoundingClientRect();
            return [Math.round(left), Math.round(top)].join();
          })
        );
      const before = yield* Effect.promise(places);

      const opened = yield* open;
      expectSteady(opened);
      expectGlide(opened);
      const closed = yield* close;
      expectSteady(closed);
      expectGlide(closed);
      expect(Math.abs((yield* Effect.promise(scrolled)) - start)).toBeLessThan(
        3
      );

      // Closed while the cards are still on their way, they all go back.
      for (let turn = 0; turn < 3; turn += 1) {
        yield* Effect.promise(() => tile.click());
        yield* Effect.promise(() => expect(panel).toBeVisible());
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() => expect(panel).toBeHidden());
        yield* still(browser);
        expect(yield* Effect.promise(places)).toEqual(before);
      }

      // Closing stays where the library was scrolled to meanwhile.
      yield* open;
      yield* scrollBy(-90);
      yield* still(browser);
      expectSteady(yield* close);

      // An edit changes how tall the tile is.
      yield* open;
      const noteWindow = yield* editNote(browser, panel);
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() => browser.keyboard.type("One more line"));
      yield* Effect.promise(() => expect(tile).toContainText("One more line"));
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(noteWindow).toHaveCount(0));
      yield* still(browser);
      expectSteady(yield* close);
    })
  ));

interface ReloadWindow {
  __columnWidths: number[];
  __reloads: number;
}

/** Counts pictures told to load again, and notes how wide the tiles get. */
const watchTiles = (browser: Browser) =>
  browser.evaluate(() => {
    const page = window as unknown as ReloadWindow;
    page.__columnWidths = [];
    page.__reloads = 0;
    const grid = document.querySelector("[data-slot='masonry-layout']");
    new MutationObserver((changes) => {
      for (const { attributeName, target } of changes) {
        if (target instanceof HTMLImageElement) {
          page.__reloads += 1;
        } else if (attributeName === "style" && target.parentNode === grid) {
          const width = Math.round((target as HTMLElement).offsetWidth);
          if (page.__columnWidths.at(-1) !== width) {
            page.__columnWidths.push(width);
          }
        }
      }
    }).observe(document.querySelector("main") ?? document.body, {
      attributeFilter: ["sizes", "src", "srcset", "style"],
      subtree: true,
    });
    return null;
  });

test("tiles and their pictures don't flicker as the sidebar or a card opens and closes", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("A card beside pictures");
      yield* gotoApp(browser, "/");
      const tile = browser.locator(
        `[data-slot='card-grid'] [data-card-id="${id}"]`
      );
      const panel = screen.getByRole("dialog");
      yield* Effect.promise(() => expect(tile).toBeVisible());
      // A new account's sample cards have pictures.
      yield* Effect.promise(() =>
        expect(
          browser.locator("[data-slot='card-grid'] img[srcset]").first()
        ).toBeVisible()
      );
      yield* still(browser);
      const gridWidth = () =>
        browser.evaluate(
          () =>
            document.querySelector("[data-slot='masonry-layout']")
              ?.clientWidth ?? 0
        );
      yield* Effect.promise(() => watchTiles(browser));
      for (const act of [
        () => browser.keyboard.press("ControlOrMeta+b"),
        () => browser.keyboard.press("ControlOrMeta+b"),
        async () => {
          await tile.click();
          await expect(panel).toBeVisible();
        },
        async () => {
          await browser.keyboard.press("Escape");
          await expect(panel).toBeHidden();
        },
      ]) {
        const before = yield* Effect.promise(gridWidth);
        yield* Effect.promise(() =>
          browser.evaluate(() => {
            const cell = document.querySelector<HTMLElement>(
              "[data-slot='masonry-layout'] > *"
            );
            (window as unknown as ReloadWindow).__columnWidths = [
              Math.round(cell?.offsetWidth ?? 0),
            ];
            return null;
          })
        );
        yield* Effect.promise(act);
        yield* Effect.promise(() => expect.poll(gridWidth).not.toBe(before));
        // The old width and one new: not another for each step of the sidebar's slide.
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser.evaluate(
                () => (window as unknown as ReloadWindow).__columnWidths.length
              )
            )
            .toBe(2)
        );
        yield* still(browser);
        expect(
          yield* Effect.promise(() =>
            browser.evaluate(
              () => (window as unknown as ReloadWindow).__columnWidths.length
            )
          )
        ).toBe(2);
      }
      expect(
        yield* Effect.promise(() =>
          browser.evaluate(() => (window as unknown as ReloadWindow).__reloads)
        )
      ).toBe(0);
    })
  ));
