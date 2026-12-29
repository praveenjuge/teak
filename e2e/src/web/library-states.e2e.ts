import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { answer, hold, pretend } from "../helpers/answers";
import { appPathname, gotoApp, withoutLive } from "../helpers/app";
import { expect, test } from "./fixtures";

test("a folder says its cards are hidden, and a deleted one shows the way out", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const folder = yield* Effect.promise(() =>
        library.client.folders.create({ name: "Private" })
      );
      const id = yield* library.create("Out of sight", { tags: ["secret"] });
      yield* Effect.promise(() =>
        library.client.cards.update(id, { folderIds: [folder.id] })
      );
      const hint = screen.getByText("Some cards are hidden.", { exact: false });
      yield* gotoApp(browser, `/f/${folder.id}`);
      yield* Effect.promise(() => expect(hint).toBeVisible());
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Add cards")).toBeVisible()
      );
      yield* Effect.promise(() => library.client.folders.delete(folder.id));
      yield* gotoApp(browser, `/f/${folder.id}`);
      yield* Effect.promise(() =>
        expect(screen.getByText("Folder not found")).toBeVisible()
      );
      yield* Effect.promise(() => expect(hint).toHaveCount(0));
      yield* Effect.promise(() =>
        screen.getByText("Go to Everything", { exact: true }).click()
      );
      yield* Effect.promise(() =>
        expect.poll(() => browser.url().then(appPathname)).toBe("/")
      );
    })
  ));

test("more like this can be tried again, until there were too many searches", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("One of a kind");
      yield* answer(
        browser,
        "GET",
        `/v1/cards/${id}/similar-summary`,
        (body) => ({
          ...body,
          isProcessing: false,
          status: "ok",
        })
      );
      yield* pretend(browser, "POST", "/v1/cards/library/meaning", {
        json: { outcome: "unavailable" },
      });
      yield* withoutLive(browser);
      yield* gotoApp(browser, `/?q=like:${id}`);
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Couldn't search by meaning right now.")
        ).toBeVisible()
      );
      yield* pretend(browser, "POST", "/v1/cards/library/meaning", {
        json: { outcome: "rate_limited" },
      });
      const again = screen.getByRole("button", "Try again");
      yield* Effect.promise(() => again.click());
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Too many searches. Try again in a minute.")
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(again).toHaveCount(0));
    })
  ));

test("a search that finds nothing offers a spelling, fewer filters, or a note", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create("Feeding a sourdough starter");
      const search = screen.getByRole("combobox");
      const query = () =>
        browser.url().then((url) => new URL(url).searchParams.get("q"));
      yield* gotoApp(browser, "/?q=sourdogh");
      yield* Effect.promise(() =>
        screen.getByRole("button", "sourdough", { exact: true }).click()
      );
      yield* Effect.promise(() => expect.poll(query).toBe("sourdough"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", ": Feeding a sourdough starter", {
            exact: false,
          })
        ).toBeVisible()
      );

      yield* gotoApp(browser, "/?q=zzzq%20tag:design");
      const main = screen.getByRole("main");
      yield* Effect.promise(() =>
        main.getByRole("button", "Remove tag:design").click()
      );
      yield* Effect.promise(() => expect.poll(query).toBe("zzzq"));
      yield* Effect.promise(() =>
        main.getByRole("button", "Clear search").click()
      );
      yield* Effect.promise(() => expect.poll(query).toBeNull());

      // However often it is pressed, it saves one note.
      yield* Effect.promise(() => search.fill("zq dentist"));
      const slow = yield* hold(browser, "POST", "/v1/cards");
      const save = main.getByRole("button", "Save as a note");
      yield* Effect.promise(() => save.dblclick());
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      yield* Effect.promise(() => expect(save).toBeDisabled());
      slow.send();
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Text: zq dentist")).toHaveCount(1)
      );
    })
  ));

test("the search box: values keep the words before them, Backspace takes chips, and +2 opens the rest", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create("A kestrel", { tags: ["design"] });
      yield* gotoApp(browser, "/");
      const search = screen.getByRole("combobox");
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      const words = Effect.fnUntraced(function* (expected: string) {
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser
                .url()
                .then((url) =>
                  (new URL(url).searchParams.get("q") ?? "")
                    .split(" ")
                    .sort()
                    .join(" ")
                )
            )
            .toBe(expected)
        );
      });
      yield* Effect.promise(() =>
        expect(search).toHaveAttribute("maxlength", "500")
      );
      yield* Effect.promise(() => search.fill("kestrel tag:des"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("option", "design", { exact: false })
        ).toBeVisible()
      );
      yield* press("Enter");
      yield* Effect.promise(() => expect(search).toHaveValue("kestrel"));
      yield* words("kestrel tag:design");

      yield* press("Enter");
      yield* Effect.promise(() => expect(search).toHaveValue(""));
      yield* Effect.promise(() => search.fill("a"));
      yield* press("Backspace");
      yield* words("kestrel tag:design");
      yield* press("Backspace");
      yield* press("Backspace");
      yield* words("");

      yield* gotoApp(browser, "/?q=one%20two%20three%20four%20five");
      const more = screen.getByRole("button", "2 more filters");
      yield* Effect.promise(() => more.focus());
      yield* press("ArrowDown");
      const rows = screen.getByRole("menuitem");
      yield* Effect.promise(() => expect(rows).toHaveCount(2));
      yield* Effect.promise(() => rows.nth(1).click());
      yield* words("four one three two");
    })
  ));

test("the View menu says what it filters, and stays open while types are picked", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/?type=audio,image&sort=oldest");
      const view = screen.getByRole("button", /^View/);
      const menu = screen.getByRole("menu");
      const types = () =>
        browser
          .url()
          .then((url) => new URL(url).searchParams.get("type") ?? "");
      yield* Effect.promise(() =>
        expect(view).toHaveAccessibleName(/Audio, Image/)
      );
      yield* Effect.promise(() => view.click());
      const checked = (name: string) =>
        Effect.promise(() =>
          expect(
            menu.getByRole("menuitemcheckbox", name, { exact: false })
          ).toHaveAttribute("aria-checked", "true")
        );
      yield* checked("Audio");
      yield* checked("Image");
      yield* Effect.promise(() =>
        expect(menu.getByRole("menuitemradio", "Oldest first")).toHaveAttribute(
          "aria-checked",
          "true"
        )
      );
      yield* Effect.promise(() =>
        menu.getByRole("menuitemcheckbox", "Video", { exact: false }).click()
      );
      yield* checked("Video");
      yield* Effect.promise(() => expect.poll(types).toContain("video"));
      yield* Effect.promise(() => expect(menu).toBeVisible());
      yield* Effect.promise(() =>
        menu.getByRole("menuitemradio", "Newest first").click()
      );
      yield* Effect.promise(() => expect(menu).toBeHidden());
    })
  ));

test("a phone's search opens focused, and Cancel clears it", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        browser.setViewport({ width: 390, height: 844 })
      );
      yield* gotoApp(browser, "/");
      const search = screen.getByRole("combobox");
      const open = screen.getByRole("button", "Search", { exact: true });
      yield* Effect.promise(() => open.click());
      yield* Effect.promise(() => expect(search).toBeFocused());
      yield* Effect.promise(() => search.fill("kestrel"));
      yield* Effect.promise(() =>
        screen.getByRole("button", "Cancel", { exact: true }).click()
      );
      yield* Effect.promise(() => expect(open).toBeVisible());
      yield* Effect.promise(() => open.click());
      yield* Effect.promise(() => expect(search).toHaveValue(""));
    })
  ));
