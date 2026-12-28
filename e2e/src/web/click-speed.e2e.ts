import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

/**
 * The most a click may take, in milliseconds, from the event to the frame
 * that shows its result. Each is at least three times what a small
 * machine takes, so only a real slowdown reaches it.
 */
const LIMITS = {
  openCard: 250,
  openMenu: 100,
  search: 150,
  switchFolder: 150,
  tick: 100,
};
/** The best of these counts: a busy machine only ever makes one slower. */
const TRIES = 4;

interface SpeedWindow {
  __took?: number | null;
}

/** Times the next `event` until an element matches `shown` and is drawn. */
const watch = (browser: Browser, event: string, shown: string) =>
  browser.evaluate(
    ([type, selector]) => {
      const page = window as unknown as SpeedWindow;
      if (document.querySelector(selector as string)) {
        throw new Error("Already shown, so there is nothing to time");
      }
      page.__took = null;
      addEventListener(
        type as string,
        ({ timeStamp }) => {
          const look = () => {
            if (document.querySelector(selector as string)) {
              // The frame that draws it has ended when this runs.
              requestAnimationFrame(() => {
                const { port1, port2 } = new MessageChannel();
                port1.onmessage = () => {
                  page.__took = performance.now() - timeStamp;
                };
                port2.postMessage(null);
              });
              return true;
            }
            return false;
          };
          const observer = new MutationObserver(() => {
            if (look()) {
              observer.disconnect();
            }
          });
          observer.observe(document, {
            attributes: true,
            childList: true,
            subtree: true,
          });
        },
        { capture: true, once: true }
      );
      return null;
    },
    [event, shown]
  );

const took = (browser: Browser) =>
  Effect.promise(async () => {
    const read = () =>
      browser.evaluate(() => (window as unknown as SpeedWindow).__took ?? null);
    await expect.poll(read).not.toBeNull();
    return (await read()) as number;
  });

test("opening a card or a menu, switching folder, searching and ticking stay fast", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      const folder = yield* Effect.promise(() =>
        library.client.folders.create({ name: "Speedy" })
      );
      yield* library.createMany(
        Array.from({ length: 20 }, (_, index) => ({
          cardType: "text" as const,
          content: `Speed card ${index} about gardens`,
        }))
      );
      const inFolder = yield* library.create("Folder card");
      yield* Effect.promise(() =>
        library.client.folders.addCards(folder.id, [inFolder])
      );
      const task = yield* library.create("- [ ] Water the plants");
      const tile = (id: string) => `[data-card-id="${id}"]`;
      const click = (selector: string) =>
        Effect.promise(() => browser.locator(selector).click());
      const best: Record<string, number> = {};
      /** Does `act` again and again, and keeps its best time. */
      const time = Effect.fnUntraced(function* (
        name: keyof typeof LIMITS,
        event: string,
        shown: string,
        act: Effect.Effect<unknown>,
        undo: Effect.Effect<unknown>
      ) {
        const times: number[] = [];
        for (let turn = 0; turn < TRIES; turn += 1) {
          yield* Effect.promise(() => watch(browser, event, shown));
          yield* act;
          times.push(yield* took(browser));
          yield* undo;
        }
        best[name] = Math.round(Math.min(...times));
      });
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      const shows = (selector: string) =>
        Effect.promise(() => expect(browser.locator(selector)).toBeVisible());
      const gone = (selector: string) =>
        Effect.promise(() => expect(browser.locator(selector)).toBeHidden());

      yield* gotoApp(browser, "/");
      yield* shows(tile(task));

      const openMenu = '[role="menu"][data-open]';
      yield* time(
        "openMenu",
        "click",
        openMenu,
        click(".view-menu-trigger"),
        Effect.andThen(press("Escape"), gone(openMenu))
      );

      const openTask = `[role="dialog"] input[type="checkbox"]`;
      yield* time(
        "openCard",
        "click",
        openTask,
        click(tile(task)),
        Effect.andThen(press("Escape"), gone(openTask))
      );

      yield* click(tile(task));
      yield* shows(openTask);
      yield* time(
        "tick",
        "click",
        `${openTask}:checked`,
        click(openTask),
        Effect.andThen(click(openTask), gone(`${openTask}:checked`))
      );
      yield* press("Escape");
      yield* gone(openTask);

      const home = screen.getByRole("link", "Everything");
      yield* time(
        "switchFolder",
        "click",
        `[data-slot="card-grid"]:not(:has(${tile(task)})) ${tile(inFolder)}`,
        Effect.promise(() => screen.getByRole("link", /^Speedy/).click()),
        Effect.andThen(
          Effect.promise(() => home.click()),
          shows(tile(task))
        )
      );

      const search = screen.getByRole("combobox");
      yield* time(
        "search",
        "input",
        `[data-slot="card-grid"]:not(:has(${tile(inFolder)})) ${tile(task)}`,
        Effect.promise(() => search.fill("plants")),
        Effect.andThen(
          Effect.promise(() => search.fill("")),
          shows(tile(inFolder))
        )
      );

      yield* Effect.logInfo("click speed (ms)", best);
      for (const [name, limit] of Object.entries(LIMITS)) {
        expect(best[name], `${name} took ${best[name]} ms`).toBeLessThan(limit);
      }
    })
  ));
