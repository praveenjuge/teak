import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const run = Date.now();
const FIRST = `Pinboard first ${run}`;
const SECOND = `Pinboard second ${run}`;
const THIRD = `Pinboard third ${run}`;

test("cards pin to a row above Everything, reorder, and leave it when archived", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids: Record<string, string> = {};
      for (const content of [FIRST, SECOND, THIRD]) {
        ids[content] = yield* library.create(content);
      }
      const pinnedOrder = () =>
        runSpec(
          Effect.promise(() => library.client.cards.pinned()).pipe(
            Effect.map((value) => value.items.map((card) => card.content))
          )
        );
      const card = (title: string) =>
        screen.getByRole("button", `Text: ${title}`, { exact: false });
      const strip = screen.getByRole("region", "Pinned");
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(card(FIRST)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(strip).toBeHidden());

      yield* Effect.promise(() => card(FIRST).focus());
      yield* press("Shift+F10");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("menuitem", "Pin to top", { exact: false })
        ).toBeVisible()
      );
      yield* press("Escape");
      yield* Effect.promise(() => expect(card(FIRST)).toBeFocused());
      yield* press("p");
      yield* Effect.promise(() =>
        expect(strip.getByRole("button", `Text: ${FIRST}`)).toBeVisible()
      );
      yield* Effect.promise(() => expect(card(FIRST)).toHaveCount(1));
      yield* Effect.promise(() => expect.poll(pinnedOrder).toEqual([FIRST]));

      yield* Effect.promise(() => card(SECOND).secondaryTap());
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Pin to top", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect.poll(pinnedOrder).toEqual([SECOND, FIRST])
      );

      yield* Effect.promise(() =>
        strip.getByRole("button", `Text: ${SECOND}`).focus()
      );
      yield* press("Alt+ArrowRight");
      yield* Effect.promise(() =>
        expect(strip.getByText("Moved to position 2 of 2.")).toBeAttached()
      );
      yield* Effect.promise(() =>
        expect(strip.getByRole("button", `Text: ${SECOND}`)).toBeFocused()
      );
      yield* Effect.promise(() =>
        expect.poll(pinnedOrder).toEqual([FIRST, SECOND])
      );
      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(strip.getByRole("button", `Text: ${SECOND}`)).toBeVisible({
          timeout: 30_000,
        })
      );
      expect(yield* Effect.promise(() => pinnedOrder())).toEqual([
        FIRST,
        SECOND,
      ]);

      // Drag tracking loads when idle.
      yield* Effect.promise(() =>
        expect(
          browser.locator("[data-pinned-strip][data-sortable]")
        ).toBeAttached({ timeout: 30_000 })
      );
      const centre = (title: string) =>
        Effect.promise(() =>
          browser.evaluate((text: string) => {
            const item = [
              ...document.querySelectorAll("[data-pinned-strip] li"),
            ].find((li) => li.textContent?.includes(text));
            const rect = item?.getBoundingClientRect();
            return rect
              ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
              : null;
          }, title)
        );
      const from = yield* centre(SECOND);
      const to = yield* centre(FIRST);
      expect(from && to).toBeTruthy();
      yield* Effect.promise(() =>
        browser.mouse.move(from?.x ?? 0, from?.y ?? 0)
      );
      yield* Effect.promise(() => browser.mouse.down());
      yield* Effect.promise(() =>
        browser.mouse.move((to?.x ?? 0) - 12, to?.y ?? 0)
      );
      yield* press("Escape");
      yield* Effect.promise(() => browser.mouse.up());
      yield* Effect.promise(() =>
        expect(strip.getByRole("button", `Text: ${SECOND}`)).toBeVisible()
      );
      expect(yield* Effect.promise(() => pinnedOrder())).toEqual([
        FIRST,
        SECOND,
      ]);

      yield* Effect.promise(() =>
        browser.mouse.move(from?.x ?? 0, from?.y ?? 0)
      );
      yield* Effect.promise(() => browser.mouse.down());
      for (const step of [1, 2, 3, 4, 5]) {
        const x = (from?.x ?? 0) + (((to?.x ?? 0) - (from?.x ?? 0)) * step) / 5;
        yield* Effect.promise(() => browser.mouse.move(x, from?.y ?? 0));
      }
      yield* Effect.promise(() => browser.mouse.up());
      yield* Effect.promise(() =>
        expect.poll(pinnedOrder).toEqual([SECOND, FIRST])
      );

      const search = screen.getByRole("combobox");
      yield* Effect.promise(() => search.fill(`is:pinned ${run}`));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() => expect(strip).toBeHidden());
      yield* Effect.promise(() =>
        expect(card(FIRST)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(card(SECOND)).toBeVisible());
      yield* Effect.promise(() => expect(card(THIRD)).toBeHidden());

      yield* gotoApp(browser, "/");
      // A key pressed before the page is live goes nowhere.
      yield* Effect.promise(() =>
        expect(
          browser.locator("[data-pinned-strip][data-sortable]")
        ).toBeAttached({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        strip.getByRole("button", `Text: ${FIRST}`).focus()
      );
      yield* press("e");
      yield* Effect.promise(() => expect.poll(pinnedOrder).toEqual([SECOND]));
      yield* gotoApp(browser, "/archive");
      yield* Effect.promise(() => card(FIRST).secondaryTap());
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("menuitem", "Select", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("menuitem", "Pin to top", { exact: false })
        ).toHaveCount(0)
      );
    })
  ));

test("a card unpinned while open stays on the page and takes the focus back", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const title = `Pinboard open ${run}`;
      const id = yield* library.create(title);
      yield* library.create(`Pinboard newer ${run}`);
      yield* library.waitForProcessing(library.ids);
      const strip = screen.getByRole("region", "Pinned");
      const card = screen.getByRole("button", `Text: ${title}`, {
        exact: false,
      });
      const toggleAndClose = Effect.fnUntraced(function* (action: string) {
        yield* Effect.promise(() => browser.keyboard.press("Enter"));
        const dialog = screen.getByRole("dialog");
        yield* Effect.promise(() => expect(dialog).toBeVisible());
        yield* Effect.promise(() =>
          dialog.getByRole("button", "More actions").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", action, { exact: false }).click()
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("menu")).toBeHidden()
        );
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() => expect(dialog).toBeHidden());
        yield* Effect.promise(() => expect(card).toBeFocused());
      });

      // The list as the server would send it again never comes, so the card is
      // where it belongs without it.
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(card).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        browser.route(/\/v1\/library\/cards/u, () => runSpec(Effect.never))
      );
      yield* Effect.promise(() => card.focus());
      yield* toggleAndClose("Pin to top");
      yield* Effect.promise(() =>
        expect(strip.getByRole("button", `Text: ${title}`)).toBeFocused()
      );
      yield* toggleAndClose("Unpin");
      yield* Effect.promise(() => expect(strip).toBeHidden());
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => library.client.cards.get(id)).pipe(
                Effect.map((value) => value.isPinned)
              )
            )
          )
          .toBe(false)
      );

      // From the row itself, with the key and from the card's own menu.
      for (const unpin of [
        () => browser.keyboard.press("p"),
        () =>
          runSpec(
            Effect.gen(function* () {
              yield* Effect.promise(() => browser.keyboard.press("Shift+F10"));
              yield* Effect.promise(() =>
                screen.getByRole("menuitem", "Unpin", { exact: false }).click()
              );
            })
          ),
      ]) {
        yield* toggleAndClose("Pin to top");
        yield* Effect.promise(() =>
          expect(strip.getByRole("button", `Text: ${title}`)).toBeFocused()
        );
        yield* Effect.promise(() => unpin());
        yield* Effect.promise(() => expect(strip).toBeHidden());
        yield* Effect.promise(() => expect(card).toBeFocused());
      }
    })
  ));

test("a 13th pin is refused with a message", ({ browser, screen, library }) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.createMany(
        Array.from({ length: 13 }, (_, index) => ({
          cardType: "text" as const,
          content: `Pin cap ${run} ${index}`,
        }))
      );
      // Card processing writes each new card after creation; pinning before it
      // settles loses the optimistic-concurrency retry.
      yield* library.waitForProcessing(library.ids);
      for (const id of library.ids.slice(0, 12)) {
        yield* Effect.promise(() => library.client.cards.setPinned(id, true));
      }
      yield* gotoApp(browser, "/");
      const extra = screen.getByRole("button", `Text: Pin cap ${run} 12`, {
        exact: false,
      });
      yield* Effect.promise(() =>
        expect(extra).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => extra.focus());
      yield* Effect.promise(() => browser.keyboard.press("p"));
      yield* Effect.promise(() =>
        expect(
          screen.getByText("You can pin up to 12 cards. Unpin one first.")
        ).toBeVisible()
      );
      expect(
        (yield* Effect.promise(() => library.client.cards.pinned())).items
      ).toHaveLength(12);
    })
  ));

test("pinned cards can't be picked, and one that leaves passes its focus on", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids: string[] = [];
      for (const name of ["one", "two", "three"]) {
        ids.push(yield* library.create(`Pinboard row ${name}`));
      }
      yield* library.waitForProcessing(ids);
      for (const id of ids) {
        yield* Effect.promise(() => library.client.cards.setPinned(id, true));
      }
      const strip = screen.getByRole("region", "Pinned");
      const card = (name: string) =>
        strip.getByRole("button", `Text: Pinboard row ${name}`);
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(
          browser.locator("[data-pinned-strip][data-sortable]")
        ).toBeAttached({ timeout: 30_000 })
      );
      // The last one pinned comes first: three, two, one.
      yield* Effect.promise(() => card("three").focus());
      yield* press("Alt+ArrowLeft");
      yield* press("x");
      yield* press("t");
      const tags = screen.getByRole("dialog", "Manage Tags");
      yield* Effect.promise(() => expect(tags).toBeVisible());
      yield* Effect.promise(() =>
        expect(
          screen.getByText("1 card selected", { exact: false })
        ).toBeHidden()
      );
      yield* press("Escape");
      yield* Effect.promise(() => expect(tags).toBeHidden());
      yield* Effect.promise(() => expect(card("three")).toBeFocused());
      yield* press("p");
      yield* Effect.promise(() => expect(card("three")).toHaveCount(0));
      yield* Effect.promise(() => expect(card("two")).toBeFocused());

      // One that leaves while the search box has the focus takes nothing.
      const search = screen.getByRole("combobox");
      yield* Effect.promise(() => search.focus());
      yield* Effect.promise(() =>
        library.client.cards.setPinned(ids[1], false)
      );
      yield* Effect.promise(() =>
        expect(card("two")).toHaveCount(0, { timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(search).toBeFocused());
      expect(
        (yield* Effect.promise(() => library.client.cards.pinned())).items.map(
          ({ content }) => content
        )
      ).toEqual(["Pinboard row one"]);
    })
  ));
