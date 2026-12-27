import { Effect } from "effect";
import { runSpec } from "../effect/suite";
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
