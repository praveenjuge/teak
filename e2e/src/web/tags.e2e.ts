import { Effect } from "effect";
import { until } from "../effect";
import { runSpec } from "../effect/suite";
import { hold, refuse } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import { pressWhileComposing } from "../helpers/page-hooks";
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

test("Tags sorts by name, and its search is in the address and follows Back", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create("Sorted one", { tags: ["zebra", "zebrafish"] });
      yield* library.create("Sorted two", { tags: ["zebra", "aardvark"] });
      yield* gotoApp(browser, "/tags?q=zebra");
      const rows = screen.getByRole("list", "Tags").getByRole("listitem");
      const field = screen.getByRole("searchbox", "Find a tag");
      const shown = (names: string[]) =>
        Effect.promise(() =>
          expect(rows).toHaveText(names.map((name) => new RegExp(`^${name}`)))
        );
      const query = () =>
        browser.url().then((url) => new URL(url).searchParams.get("q"));
      yield* Effect.promise(() => expect(field).toHaveValue("zebra"));
      yield* shown(["zebra", "zebrafish"]);
      yield* Effect.promise(() => field.fill("aard"));
      yield* shown(["aardvark"]);
      yield* Effect.promise(() => expect.poll(query).toBe("aard"));
      yield* Effect.promise(() => field.fill("nothing like it"));
      yield* Effect.promise(() => expect(rows).toHaveCount(0));
      yield* Effect.promise(() =>
        screen.getByRole("button", "Clear search").click()
      );
      yield* Effect.promise(() => expect(field).toBeFocused());
      yield* Effect.promise(() => expect(field).toHaveValue(""));
      yield* Effect.promise(() => expect.poll(query).toBeNull());

      // A link to another search and Back both change the field.
      yield* Effect.promise(() => field.fill("zebraf"));
      yield* Effect.promise(() => expect.poll(query).toBe("zebraf"));
      yield* Effect.promise(() => screen.getByRole("link", "Tags").click());
      yield* Effect.promise(() => expect(field).toHaveValue(""));
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() => expect(field).toHaveValue("zebraf"));
      yield* shown(["zebrafish"]);
      yield* Effect.promise(() => field.fill(""));

      const position = (name: string) =>
        Effect.promise(() => rows.allTextContents()).pipe(
          Effect.map((all) => all.findIndex((text) => text.startsWith(name)))
        );
      expect(yield* position("zebra")).toBeLessThan(
        yield* position("aardvark")
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "Sort: Most used").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitemradio", "Name").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Sort: Name")).toBeVisible()
      );
      yield* Effect.promise(() => expect(rows.first()).toHaveText(/^aardvark/));
    })
  ));

test("a refused tag change says so, and a taken name offers to merge", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const card = yield* library.create("Tagged twice", {
        tags: ["alpha", "beta", "gamma"],
      });
      yield* gotoApp(browser, "/tags");
      const open = Effect.fnUntraced(function* (tag: string, item: string) {
        yield* Effect.promise(() =>
          screen.getByRole("button", `More for ${tag}`).click()
        );
        yield* Effect.promise(() => screen.getByRole("menuitem", item).click());
      });

      const outage = yield* refuse(browser, "POST", "/v1/tags/delete");
      yield* open("gamma", "Delete…");
      const remove = screen.getByRole("dialog", "Delete “gamma”?");
      yield* Effect.promise(() =>
        remove.getByRole("button", "Delete tag").click()
      );
      yield* Effect.promise(() =>
        expect(remove.getByRole("alert")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(remove.getByRole("button", "Delete tag")).toBeEnabled()
      );
      yield* outage.works;
      yield* Effect.promise(() => remove.getByRole("button", "Cancel").click());

      // A name another tag has offers to merge into it.
      yield* open("gamma", "Rename…");
      const rename = screen.getByRole("dialog", "Rename tag");
      yield* Effect.promise(() =>
        expect(rename.getByLabel("New name")).toHaveValue("gamma")
      );
      yield* Effect.promise(() =>
        expect(rename.getByRole("button", "Rename")).toBeDisabled()
      );
      yield* Effect.promise(() => rename.getByLabel("New name").fill("#ALPHA"));
      yield* Effect.promise(() =>
        rename.getByRole("button", "Merge into “alpha” instead").click()
      );

      // The keys pick a tag; only a second Enter merges.
      const merge = screen.getByRole("dialog", "Merge “gamma” into…");
      const find = merge.getByLabel("Find a tag");
      const active = () =>
        browser.evaluate(
          () =>
            document.getElementById(
              document.activeElement?.getAttribute("aria-activedescendant") ??
                ""
            )?.textContent ?? ""
        );
      yield* Effect.promise(() => find.focus());
      yield* Effect.promise(() => find.fill("beta"));
      yield* Effect.promise(() => expect.poll(active).toContain("beta"));
      yield* pressWhileComposing(browser, "Enter");
      const submit = merge.getByRole("button", /^Merge/);
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() =>
        expect(submit).toHaveText("Merge into “beta”")
      );
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Merged “gamma” into “beta”", { exact: true })
        ).toBeVisible({ timeout: 30_000 })
      );
      expect(
        (yield* Effect.promise(() => library.client.cards.get(card))).tags
      ).toEqual(["alpha", "beta"]);
    })
  ));

test("a card's tags dialog keeps quick edits, drops a refused one, and undoes hiding", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Quickly tagged", { tags: ["manual"] });
      yield* library.waitForProcessing([id]);
      const tagsOf = () =>
        library.client.cards.get(id).then(({ tags }) => tags);
      yield* gotoApp(browser, "/");
      const card = screen.getByRole("button", ": Quickly tagged", {
        exact: false,
      });
      yield* Effect.promise(() => card.focus());
      yield* Effect.promise(() => browser.keyboard.press("t"));
      const dialog = screen.getByRole("dialog", "Manage Tags");
      const field = dialog.getByRole("textbox");
      const add = (tag: string) =>
        Effect.promise(() => field.fill(tag)).pipe(
          Effect.andThen(Effect.promise(() => field.press("Enter")))
        );
      yield* Effect.promise(() => field.fill("#Draft"));
      yield* Effect.promise(() => field.focus());
      yield* pressWhileComposing(browser, "Enter");
      yield* Effect.promise(() => expect(field).toHaveValue("#Draft"));

      // Sent one after another while the card still shows its old tags.
      const slow = yield* hold(browser, "PATCH", `/v1/cards/${id}`);
      yield* Effect.promise(() => field.press("Enter"));
      yield* Effect.promise(() => expect(field).toHaveValue(""));
      yield* add("later");
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Remove user tag manual").click()
      );
      yield* until(
        "the edits to be saved",
        Effect.sync(slow.send).pipe(Effect.andThen(Effect.promise(tagsOf))),
        (tags) => tags.join() === "draft,later"
      );
      yield* Effect.promise(() =>
        browser.unroute({ method: "PATCH", url: `**/v1/cards/${id}` })
      );

      yield* add("a".repeat(65));
      yield* Effect.promise(() =>
        expect(dialog.getByRole("alert")).toHaveText(
          "Each tag must be at most 64 characters"
        )
      );
      yield* Effect.promise(() => expect(field).toHaveValue("a".repeat(65)));

      const outage = yield* refuse(browser, "PATCH", `/v1/cards/${id}`, 400);
      yield* add("refused");
      yield* Effect.promise(() =>
        expect.poll(() => outage.sent.length).toBe(1)
      );
      yield* outage.works;
      yield* Effect.promise(() =>
        expect(
          dialog.getByRole("button", "Remove user tag refused")
        ).toHaveCount(0)
      );
      yield* add("kept");
      yield* Effect.promise(() =>
        expect.poll(tagsOf).toEqual(["draft", "later", "kept"])
      );

      // "secret" hides the card; Undo takes only that tag off.
      yield* add("secret");
      yield* Effect.promise(() =>
        browser
          .locator('[data-slot="toast"]')
          .getByRole("button", "Undo")
          .click()
      );
      yield* Effect.promise(() =>
        expect.poll(tagsOf).toEqual(["draft", "later", "kept"])
      );
    })
  ));

test("removing tags in bulk takes picked and typed ones, and forgets them after Cancel", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const marker = `bulkoff${Date.now().toString(36)}`;
      const ids: string[] = [];
      for (const name of ["alpha", "beta"]) {
        ids.push(
          yield* library.create(`${marker} ${name}`, {
            tags: ["old", "typed", "stays"],
          })
        );
      }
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
      const dialog = screen.getByRole("dialog", "Remove tags from 2 cards");
      const open = Effect.gen(function* () {
        yield* Effect.promise(() =>
          screen.getByRole("button", "More actions").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Remove tags…", { exact: false }).click()
        );
      });
      const pick = dialog.getByRole("button", "old", { exact: true });
      yield* open;
      yield* Effect.promise(() => pick.click());
      yield* Effect.promise(() =>
        expect(pick).toHaveAttribute("aria-pressed", "true")
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Cancel").click());
      yield* open;
      yield* Effect.promise(() =>
        expect(pick).toHaveAttribute("aria-pressed", "false")
      );
      const submit = dialog.getByRole("button", "Remove tags");
      yield* Effect.promise(() => expect(submit).toBeDisabled());
      yield* Effect.promise(() => pick.click());
      yield* Effect.promise(() =>
        dialog.getByRole("textbox").fill("old, typed")
      );
      yield* Effect.promise(() => submit.click());
      for (const id of ids) {
        yield* Effect.promise(() =>
          expect
            .poll(() => library.client.cards.get(id).then(({ tags }) => tags))
            .toEqual(["stays"])
        );
      }
    })
  ));
