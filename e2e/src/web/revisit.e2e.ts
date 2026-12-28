import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold, refuse } from "../helpers/answers";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const TAG = "revisit-pass";
const VISIBLE = 22;
const PAGE_WITHOUT_CARD_QUERIES = "/settings";

const paramOf = (url: Promise<string>, name: string) =>
  runSpec(
    Effect.promise(() => url).pipe(
      Effect.map((value) => new URL(value).searchParams.get(name))
    )
  );

test("Revisit deals 20 cards to keep or archive, and 20 more without repeats", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, PAGE_WITHOUT_CARD_QUERIES);
      const contents = Array.from(
        { length: VISIBLE },
        (_, index) => `Revisit card ${String(index).padStart(2, "0")}`
      );
      const ids = yield* library.createMany([
        ...contents.map((content) => ({
          cardType: "text" as const,
          content,
          tags: [TAG],
        })),
        {
          cardType: "text" as const,
          content: "Revisit hidden card",
          tags: [TAG, "secret"],
        },
      ]);
      const idsByText = new Map(
        contents.map((content, index) => [content, ids[index] ?? ""])
      );
      yield* library.waitForProcessing(idsByText.values());
      const isArchived = (text: string) =>
        runSpec(
          Effect.gen(function* () {
            const id = idsByText.get(text);
            return id
              ? (yield* Effect.promise(() => library.client.cards.get(id)))
                  .isArchived
              : undefined;
          })
        );
      const deck = screen.getByRole("dialog", "Revisit");
      const progress = (text: string) => deck.getByText(text, { exact: true });
      const current = () =>
        Effect.promise(() =>
          browser.evaluate(
            () =>
              document
                .querySelector(
                  '[data-revisit-deck] button[aria-label^="Open details"]'
                )
                ?.textContent?.trim() ?? ""
          )
        );
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));

      yield* gotoApp(browser, `/?tag=${TAG}`);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Text: Revisit card 21", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );

      yield* Effect.promise(() =>
        screen.getByRole("button", "View", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitemradio", "Revisit").click()
      );
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "sort")).toBe("revisit")
      );
      const seed = yield* Effect.promise(() => paramOf(browser.url(), "seed"));
      expect(seed).toMatch(/^\d+$/);
      yield* Effect.promise(() =>
        expect(progress("1 of 20")).toBeVisible({ timeout: 30_000 })
      );
      const first = yield* current();
      expect(first).toMatch(/^Revisit card \d\d$/);

      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(progress("1 of 20")).toBeVisible({ timeout: 30_000 })
      );
      expect(yield* current()).toBe(first);

      yield* press("ArrowLeft");
      yield* Effect.promise(() =>
        expect(screen.getByText("Archived 1 card")).toBeVisible()
      );
      yield* Effect.promise(() => expect(progress("2 of 20")).toBeVisible());
      yield* Effect.promise(() =>
        expect.poll(() => isArchived(first)).toBe(true)
      );
      yield* press("z");
      yield* Effect.promise(() => expect(progress("1 of 20")).toBeVisible());
      expect(yield* current()).toBe(first);
      yield* Effect.promise(() =>
        expect.poll(() => isArchived(first)).toBe(false)
      );

      yield* press("ArrowLeft");
      yield* Effect.promise(() => expect(progress("2 of 20")).toBeVisible());
      const second = yield* current();
      yield* Effect.promise(() =>
        expect.poll(() => isArchived(first)).toBe(true)
      );
      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(progress("1 of 19")).toBeVisible({ timeout: 30_000 })
      );
      expect(yield* current()).toBe(second);

      const seen: string[] = [];
      const keep = Effect.fnUntraced(function* (from: number, total: number) {
        for (let position = from; position <= total; position++) {
          yield* Effect.promise(() =>
            expect(progress(`${position} of ${total}`)).toBeVisible()
          );
          seen.push(yield* current());
          yield* press("ArrowRight");
        }
      });

      // A kept card is remembered: the deck goes on where it was left.
      seen.push(second);
      const kept = browser.waitForResponse("**/v1/cards/*/revisited");
      yield* press("ArrowRight");
      yield* Effect.promise(() => kept);
      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(progress("1 of 18")).toBeVisible({ timeout: 30_000 })
      );
      yield* keep(1, 18);
      yield* Effect.promise(() =>
        deck.getByRole("button", "Revisit 20 more").click()
      );
      yield* Effect.promise(() =>
        expect(progress("1 of 2")).toBeVisible({ timeout: 30_000 })
      );
      yield* keep(1, 2);
      yield* Effect.promise(() =>
        expect(deck.getByRole("button", "Start over")).toBeVisible()
      );
      yield* Effect.promise(() =>
        deck.getByRole("button", "Start over").click()
      );
      yield* Effect.promise(() =>
        expect(progress("1 of 20")).toBeVisible({ timeout: 30_000 })
      );
      expect(new Set(seen).size).toBe(VISIBLE - 1);
      expect(seen).not.toContain(first);
      expect(seen.some((text) => text.includes("hidden"))).toBe(false);

      yield* press("Escape");
      yield* Effect.promise(() => expect(deck).toBeHidden());
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "sort")).toBeNull()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Text: ${second}`, { exact: false })
        ).toBeVisible()
      );
    })
  ));

test("Esc goes Back to the order Revisit was picked from", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create("Revisit back card", { tags: [`${TAG}-back`] });
      yield* gotoApp(browser, `/?tag=${TAG}-back&sort=oldest`);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Text: Revisit back card", {
            exact: false,
          })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "View", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitemradio", "Revisit").click()
      );
      const deck = screen.getByRole("dialog", "Revisit");
      yield* Effect.promise(() =>
        expect(deck.getByText("1 of 1", { exact: true })).toBeVisible({
          timeout: 30_000,
        })
      );

      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(deck).toBeHidden());
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "sort")).toBe("oldest")
      );
      yield* Effect.promise(() => browser.forward());
      yield* Effect.promise(() =>
        expect(deck.getByText("1 of 1", { exact: true })).toBeVisible({
          timeout: 30_000,
        })
      );
    })
  ));

test("Esc after a card's details still returns to the order Revisit was picked from", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create("Revisit details card", {
        tags: [`${TAG}-details`],
      });
      yield* gotoApp(browser, `/?tag=${TAG}-details&sort=oldest`);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Text: Revisit details card", {
            exact: false,
          })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "View", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitemradio", "Revisit").click()
      );
      const deck = screen.getByRole("dialog", "Revisit");
      yield* Effect.promise(() =>
        expect(deck.getByText("1 of 1", { exact: true })).toBeVisible({
          timeout: 30_000,
        })
      );

      yield* Effect.promise(() => browser.keyboard.press(" "));
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "card")).not.toBeNull()
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "card")).toBeNull()
      );
      yield* Effect.promise(() =>
        expect(deck.getByText("1 of 1", { exact: true })).toBeVisible()
      );

      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(deck).toBeHidden());
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "sort")).toBe("oldest")
      );
    })
  ));

test("Revisit waits for a slow archive, and a refused one keeps the card", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const tag = `${TAG}-slow`;
      for (const name of ["one", "two", "three"]) {
        yield* library.create(`Revisit slow ${name}`, { tags: [tag] });
      }
      const outage = yield* refuse(browser, "POST", "/v1/cards/revisit", 400);
      yield* gotoApp(browser, `/?tag=${tag}&sort=revisit`);
      const deck = screen.getByRole("dialog", "Revisit");
      const at = (position: string) =>
        Effect.promise(() =>
          expect(deck.getByText(position, { exact: true }).first()).toBeVisible(
            {
              timeout: 30_000,
            }
          )
        );
      const button = (name: string) => deck.getByRole("button", name);
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      yield* at("Couldn't load cards");
      yield* outage.works;
      yield* Effect.promise(() => button("Retry").click());
      yield* at("1 of 3");
      const top = () =>
        Effect.promise(() =>
          deck.getByRole("button", /^Open details/).textContent()
        );
      const first = yield* top();
      const archivedOnServer = Effect.promise(() =>
        library.client.cards.list({ tag, archived: "only" })
      ).pipe(Effect.map(({ items }) => items.length));

      const refused = yield* refuse(browser, "POST", "/v1/cards/bulk", 400);
      yield* press("a");
      yield* Effect.promise(() =>
        expect(screen.getByText("Couldn't archive these cards")).toBeVisible()
      );
      yield* at("1 of 3");
      expect(yield* top()).toBe(first);
      yield* refused.works;

      // Clicked twice while on its way, it is sent once; Z takes it back.
      const slow = yield* hold(browser, "POST", "/v1/cards/bulk");
      yield* Effect.promise(() => button("Archive").dblclick());
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      yield* press("z");
      yield* press("k");
      expect(yield* top()).toBe(first);
      slow.send();
      // Taking it back is a write of its own.
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      slow.send();
      yield* Effect.promise(() =>
        expect.poll(() => runSpec(archivedOnServer)).toBe(0)
      );
      yield* at("1 of 3");
      expect(yield* top()).toBe(first);
      yield* Effect.promise(() =>
        browser.unroute({ method: "POST", url: "**/v1/cards/bulk" })
      );
      yield* press("k");
      yield* at("2 of 3");

      // The end sums the round up, and Z brings its last archived card back.
      const second = yield* top();
      yield* press("a");
      yield* at("3 of 3");
      yield* press("k");
      yield* at("All caught up");
      yield* at("1 archived · 2 kept");
      yield* Effect.promise(() => expect(button("Start over")).toBeFocused());
      yield* press("z");
      yield* Effect.promise(() =>
        expect(deck.getByRole("button", /^Open details/)).toHaveText(
          second ?? ""
        )
      );
      yield* Effect.promise(() => button("Close Revisit").click());
      yield* Effect.promise(() => expect(deck).toBeHidden());
    })
  ));

test("Revisit follows a swipe: a short one does nothing, a long one keeps", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const tag = `${TAG}-swipe`;
      yield* library.create("Revisit swipe one", { tags: [tag] });
      yield* library.create("Revisit swipe two", { tags: [tag] });
      yield* gotoApp(browser, `/?tag=${tag}&sort=revisit`);
      const deck = screen.getByRole("dialog", "Revisit");
      const at = (position: string) =>
        Effect.promise(() =>
          expect(deck.getByText(position, { exact: true }).first()).toBeVisible(
            {
              timeout: 30_000,
            }
          )
        );
      yield* at("1 of 2");
      const card = deck.getByRole("button", /^Open details/);
      const drag = (by: number) =>
        Effect.gen(function* () {
          const box = yield* Effect.promise(() => card.boundingBox());
          const x = (box?.x ?? 0) + (box?.width ?? 0) / 2;
          const y = (box?.y ?? 0) + (box?.height ?? 0) / 2;
          yield* Effect.promise(() => browser.mouse.move(x, y));
          yield* Effect.promise(() => browser.mouse.down());
          yield* Effect.promise(() => browser.mouse.move(x + by / 2, y));
          yield* Effect.promise(() => browser.mouse.move(x + by, y));
        });
      yield* drag(40);
      yield* Effect.promise(() => browser.mouse.up());
      yield* at("1 of 2");
      expect(yield* Effect.promise(() => paramOf(browser.url(), "card"))).toBe(
        null
      );
      yield* drag(160);
      yield* Effect.promise(() =>
        expect(deck.getByText("Release to keep")).toBeVisible()
      );
      yield* Effect.promise(() => browser.mouse.up());
      yield* at("2 of 2");
      yield* Effect.promise(() => deck.getByRole("button", "Keep").click());
      yield* at("0 archived · 2 kept");

      // Starting over is still that after it failed once.
      const outage = yield* refuse(browser, "POST", "/v1/cards/revisit", 400);
      yield* Effect.promise(() =>
        deck.getByRole("button", "Start over").click()
      );
      yield* at("Couldn't load cards");
      yield* outage.works;
      yield* Effect.promise(() => deck.getByRole("button", "Retry").click());
      yield* at("1 of 2");
    })
  ));
