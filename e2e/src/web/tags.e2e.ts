import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const ALPHA = "Tagged alpha card";
const BETA = "Tagged beta card";
const GAMMA = "Tagged gamma card";

test("open a tag's cards, then rename, merge and delete it everywhere", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const create = (content: string, tags: string[]) =>
        library.create(content, { tags });
      const alpha = yield* create(ALPHA, ["Design", "web"]);
      yield* create(BETA, ["design"]);
      const gamma = yield* create(GAMMA, ["web"]);
      const tagsOf = (id: string) =>
        Effect.promise(() => library.client.cards.get(id)).pipe(
          Effect.map((value) => value.tags)
        );

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => screen.getByRole("link", "Tags").click());
      yield* Effect.promise(() => expect(browser).toHaveURL(/\/tags$/));
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Tags")).toHaveAttribute(
          "aria-current",
          "page"
        )
      );
      const tagRow = (name: string) =>
        screen.getByRole("link", `${name} `, { exact: false });
      const design = tagRow("design");
      yield* Effect.promise(() =>
        expect(design).toBeVisible({ timeout: 60_000 })
      );
      yield* Effect.promise(() => expect(tagRow("web")).toBeVisible());

      yield* Effect.promise(() =>
        screen.getByRole("searchbox", "Find a tag").fill("WE")
      );
      yield* Effect.promise(() => expect(tagRow("web")).toBeVisible());
      yield* Effect.promise(() => expect(design).not.toBeVisible());
      yield* Effect.promise(() =>
        screen.getByRole("searchbox", "Find a tag").fill("")
      );

      yield* Effect.promise(() => design.click());
      yield* Effect.promise(() => expect(browser).toHaveURL(/\/\?tag=design$/));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove tag filter design")
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(ALPHA)).toBeVisible()
      );
      yield* Effect.promise(() => expect(screen.getByText(BETA)).toBeVisible());
      yield* Effect.promise(() =>
        expect(screen.getByText(GAMMA)).not.toBeVisible()
      );

      yield* Effect.promise(() => screen.getByRole("link", "Tags").click());
      yield* Effect.promise(() =>
        screen.getByRole("button", "More for design").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Rename…").click()
      );
      const rename = screen.getByRole("dialog", "Rename tag");
      yield* Effect.promise(() =>
        rename.getByLabel("New name").fill("Design Systems")
      );
      yield* Effect.promise(() => rename.getByRole("button", "Rename").click());
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Renamed “design” to “Design Systems”", {
            exact: true,
          })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(tagRow("design systems")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Design Systems", { exact: true })
        ).toBeVisible()
      );
      expect(yield* tagsOf(alpha)).toEqual(["Design Systems", "web"]);

      yield* Effect.promise(() =>
        screen.getByRole("button", "More for web").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Merge into…").click()
      );
      const merge = screen.getByRole("dialog", "Merge “web” into…");
      yield* Effect.promise(() =>
        merge.getByRole("option", "design systems", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        merge.getByRole("button", "Merge into “Design Systems”").click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Merged “web” into “Design Systems”", {
            exact: true,
          })
        ).toBeVisible({ timeout: 30_000 })
      );
      expect(yield* tagsOf(alpha)).toEqual(["Design Systems"]);
      expect(yield* tagsOf(gamma)).toEqual(["Design Systems"]);

      yield* Effect.promise(() =>
        screen.getByRole("button", "More for Design Systems").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Delete…").click()
      );
      yield* Effect.promise(() =>
        screen
          .getByRole("dialog", "Delete “Design Systems”?")
          .getByRole("button", "Delete tag")
          .click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Deleted “design systems”", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "More for Design Systems")
        ).not.toBeVisible()
      );
      expect(yield* tagsOf(alpha)).toEqual([]);
    })
  ));

test("a long tag truncates on a phone instead of widening the page", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const longTag = "W".repeat(64);
      yield* library.create("Card with a long tag", { tags: [longTag] });

      yield* Effect.promise(() =>
        browser.setViewport({ width: 320, height: 640 })
      );
      yield* gotoApp(browser, "/tags");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("link", `${longTag.toLowerCase()} `, {
            exact: false,
          })
        ).toBeVisible({ timeout: 60_000 })
      );
      expect(
        yield* Effect.promise(() =>
          browser.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth
          )
        )
      ).toBe(true);
    })
  ));

test("bulk tags apply only after confirming the selection", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const marker = `batchtag${Date.now().toString(36)}`;
      const first = yield* library.create(`${marker} alpha`);
      const second = yield* library.create(`${marker} beta`);
      yield* gotoApp(browser, `/?q=${marker}`);
      yield* Effect.promise(() =>
        screen.getByText(`${marker} alpha`, { exact: false }).secondaryTap()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Select", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByText(`${marker} beta`, { exact: false }).click()
      );
      const open = Effect.fnUntraced(function* () {
        yield* Effect.promise(() =>
          screen.getByRole("button", "More actions").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Add tags…", { exact: false }).click()
        );
      });
      yield* open();
      const dialog = screen.getByRole("dialog", "Add tags to 2 cards");
      const input = dialog.getByRole("textbox");
      yield* Effect.promise(() => input.fill("discard"));
      yield* Effect.promise(() => dialog.getByRole("button", "Cancel").click());
      yield* Effect.promise(() => expect(dialog).toBeHidden());
      yield* open();
      yield* Effect.promise(() => expect(input).toHaveValue(""));
      yield* Effect.promise(() => input.fill("summer, winter"));
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Add tags").click()
      );
      for (const id of [first, second]) {
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              runSpec(
                Effect.promise(() => library.client.cards.get(id)).pipe(
                  Effect.map((value) => value.tags)
                )
              )
            )
            .toEqual(["summer", "winter"])
        );
      }
    })
  ));
