import { randomOf } from "@teak/shared/testing/random";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { until } from "../effect/waits";
import { gotoApp, reloadApp } from "../helpers/app";
import { setOnline } from "../helpers/page-hooks";
import { expectProblem } from "../helpers/page-watch";
import { expect, test } from "./fixtures";

const JOURNALS = ["teak-sync-", "teak-library-"];

/**
 * A minute of someone quick at the keyboard: random keys on random cards, in
 * each view. After every few, the page must show what the server has, and a
 * reload must change nothing. In a round now and then the connection is gone:
 * its edits must arrive once it is back. It finds what no spec was written for: a stale
 * list, an undo that brings back too little, a card shown twice.
 *
 * A failure names its seed: put it alone in SEEDS to repeat it.
 */
const SEEDS = [11, 23, 33];
const ROUNDS = 6;
const KEYS_A_ROUND = 5;

const VIEWS = {
  Archive: { key: "a", query: { archived: "only" } },
  Everything: { key: "e", query: {} },
  Favorites: { key: "f", query: { favorited: true } },
} as const;
const CARD_KEYS = ["f", "p", "e", "Delete", "undo", "open", "move"] as const;

for (const seed of SEEDS) {
  test(`random keys on cards never leave the page and the server apart, seed ${seed}`, ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const { chance, pick } = randomOf(seed);
        // Each edit reads the lists again, and nobody edits this quickly.
        expectProblem(browser, "storm", /\/v1\/(?:cards|folders|me)\b/);
        yield* library.createMany(
          Array.from({ length: 6 }, (_, at) => ({
            cardType: "text" as const,
            content: `Random card ${at}`,
          }))
        );
        yield* gotoApp(browser, "/");
        // The device's own copy and journal open a moment after the page.
        yield* until(
          "the page to be ready for going offline",
          Effect.promise(() =>
            browser.evaluate(
              (names) =>
                indexedDB
                  .databases()
                  .then((all) =>
                    names.every((prefix) =>
                      all.some(({ name }) => name?.startsWith(prefix))
                    )
                  ),
              JOURNALS
            )
          ),
          (ready) => ready
        );
        let online = true;
        yield* Effect.promise(() =>
          browser.route(/\/v1\//u, (route) =>
            online ? route.continue() : route.abort()
          )
        );
        const connect = (up: boolean) =>
          Effect.suspend(() => {
            online = up;
            done.push(up ? "online" : "offline");
            return setOnline(browser, up);
          });
        const done: string[] = [];
        let view: keyof typeof VIEWS = "Everything";

        const shown = () =>
          browser.evaluate(() =>
            [...document.querySelectorAll("[data-card-shell]")]
              .map((shell) => {
                const id = shell
                  .querySelector("[data-card-id]")
                  ?.getAttribute("data-card-id");
                const favorite = shell.querySelector(
                  '[aria-label="Unfavorite"]'
                );
                return `${id}${favorite ? " favorite" : ""}`;
              })
              .sort()
          );
        const kept = async () => {
          const { items } = await library.client.cards.list({
            limit: 50,
            ...VIEWS[view].query,
          });
          return items
            .map((card) => `${card.id}${card.isFavorited ? " favorite" : ""}`)
            .sort();
        };
        const agree = (when: string) =>
          Effect.promise(() =>
            expect
              .poll(
                async () => {
                  const [page, server] = await Promise.all([shown(), kept()]);
                  return {
                    onlyOnPage: page.filter((card) => !server.includes(card)),
                    onlyOnServer: server.filter((card) => !page.includes(card)),
                    twice: page.length - new Set(page).size,
                  };
                },
                { message: `${when}, ${view}, after ${done.join(", ")}` }
              )
              .toEqual({ onlyOnPage: [], onlyOnServer: [], twice: 0 })
          );
        const press = (key: string) =>
          Effect.promise(() => browser.keyboard.press(key));

        for (let round = 0; round < ROUNDS; round += 1) {
          view = pick(Object.keys(VIEWS) as (keyof typeof VIEWS)[]);
          yield* press("g");
          yield* press(VIEWS[view].key);
          yield* agree("opened");
          const dropped = chance(0.4);
          if (dropped) {
            yield* connect(false);
          }
          for (let at = 0; at < KEYS_A_ROUND; at += 1) {
            const cards = yield* Effect.promise(shown);
            const id = pick(cards)?.split(" ")[0];
            const key = pick(CARD_KEYS);
            if (!id) {
              break;
            }
            done.push(`${key} ${id}`);
            // A card or a toast can go between looking and pressing.
            const there = yield* Effect.promise(() =>
              browser.evaluate(
                ([undo, cardId]) => {
                  const found = undo
                    ? [...document.querySelectorAll("button")].findLast(
                        (button) => button.textContent === "Undo"
                      )
                    : document.querySelector<HTMLElement>(
                        `[data-card-id="${cardId}"]`
                      );
                  found?.focus();
                  if (undo) {
                    found?.click();
                  }
                  return Boolean(found);
                },
                [key === "undo", id] as const
              )
            );
            if (!there || key === "undo") {
              continue;
            }
            if (key === "open") {
              yield* press("Enter");
              // Its list can hear it left just before the key.
              const opened = yield* until(
                "the card to open, or be gone",
                Effect.promise(async () => {
                  if (await screen.getByRole("dialog").isVisible()) {
                    return "open";
                  }
                  if ((await browser.url()).includes("card=")) {
                    return "";
                  }
                  const ids = await shown();
                  return ids.some((card) => card.startsWith(id)) ? "" : "gone";
                }),
                (now) => now !== ""
              );
              if (opened === "gone") {
                continue;
              }
              yield* press("Escape");
              yield* Effect.promise(() =>
                expect(screen.getByRole("dialog")).toBeHidden()
              );
            } else {
              yield* press(key === "move" ? "ArrowRight" : key);
            }
          }
          if (dropped) {
            yield* connect(true);
          }
          yield* agree("edited");
        }
        yield* reloadApp(browser);
        yield* agree("reloaded");
      })
    ));
}
