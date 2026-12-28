import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { expectVault, fillAndSubmitTextCard, gotoApp } from "../helpers/app";
import { hold } from "../helpers/answers";
import { pressWhileComposing } from "../helpers/page-hooks";
import { expect, test } from "./fixtures";

const toast = (browser: Parameters<typeof gotoApp>[0], text: string | RegExp) =>
  browser.locator('[data-slot="toast"]').filter({ hasText: text });

test("folder rules tag a folder's cards with Undo, and file new matching cards", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });

      yield* Effect.promise(() =>
        screen.getByRole("link", "Start here").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "Edit folder").click()
      );
      const dialog = screen.getByRole("dialog", "Edit folder");
      yield* Effect.promise(() =>
        expect(dialog.getByLabel("Add these tags")).toHaveCount(0)
      );
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Add a rule").click()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByLabel("Add these tags")).toBeFocused()
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Add these tags").fill("onboarding")
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Save").click());
      const updated = toast(browser, /Updated \d+ cards in Start here/);
      yield* Effect.promise(() =>
        expect(updated).toBeVisible({ timeout: 60_000 })
      );
      yield* Effect.promise(() => updated.getByRole("button", "Undo").click());
      yield* Effect.promise(() =>
        expect(
          toast(browser, "Undid the rules run for Start here")
        ).toBeVisible({ timeout: 60_000 })
      );

      // A search that can't be a rule is refused before saving.
      yield* Effect.promise(() =>
        screen.getByRole("button", "Edit folder").click()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove onboarding")).toBeVisible()
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Auto-file cards that match").fill("mood:calm")
      );
      yield* Effect.promise(() =>
        expect(
          dialog.getByText("Folder rules can't use like: or mood:", {
            exact: false,
          })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Save")).toBeDisabled()
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Cancel").click());

      yield* Effect.promise(() =>
        screen.getByRole("button", "New folder").first().click()
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").fill("Birds")
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").press("Enter")
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "More for Birds").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Edit…").click()
      );
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Add a rule").click()
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Add these tags").fill("birding")
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Add these tags").press("Enter")
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Auto-file cards that match").fill("kestrel")
      );
      yield* Effect.promise(() =>
        expect(dialog.getByText("No cards match")).toBeVisible()
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Save").click());
      yield* Effect.promise(() => expect(dialog).toHaveCount(0));

      yield* Effect.promise(() =>
        screen.getByRole("link", "Everything").click()
      );
      yield* expectVault({ browser, screen });
      yield* fillAndSubmitTextCard(
        { browser, screen },
        "A kestrel hovering over the meadow"
      );
      yield* Effect.promise(() => screen.getByRole("link", "Birds").click());
      yield* Effect.promise(() =>
        expect(
          screen.getByPlaceholder("Search Birds", { visible: true })
        ).toBeVisible({
          timeout: 30_000,
        })
      );
      const filed = screen.getByRole(
        "button",
        "Text: A kestrel hovering over the meadow"
      );
      yield* Effect.promise(() =>
        expect(filed).toBeVisible({ timeout: 90_000 })
      );
      yield* Effect.promise(() => filed.click({ timeout: 90_000 }));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "birding", { exact: true })
        ).toBeVisible()
      );
    })
  ));

test("the folder dialog warns about hiding tags, and a rename sends no rules", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const make = (name: string, autoTags: string[]) =>
        Effect.promise(() => library.client.folders.create({ name })).pipe(
          Effect.tap(({ id }) =>
            Effect.promise(() =>
              library.client.folders.update(id, { autoTags })
            )
          )
        );
      const fonts = yield* make("Fonts", ["type"]);
      yield* make("Maps", []);
      yield* gotoApp(browser, "/");
      const dialog = screen.getByRole("dialog", "Edit folder");
      const name = dialog.getByLabel("Name");
      const tags = dialog.getByLabel("Add these tags");
      const edit = Effect.fnUntraced(function* (folder: string) {
        yield* Effect.promise(() =>
          screen.getByRole("button", `More for ${folder}`).click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Edit…").click()
        );
        yield* Effect.promise(() => expect(name).toHaveValue(folder));
      });

      yield* edit("Fonts");
      const hides = (tag: string) =>
        dialog.getByText(
          `Cards in this folder will be hidden from your library, because of the tag ${tag}.`
        );
      yield* Effect.promise(() => tags.fill("hidden"));
      yield* Effect.promise(() => expect(hides("hidden")).toBeVisible());
      yield* Effect.promise(() => tags.fill("#Secret"));
      yield* Effect.promise(() => expect(hides("Secret")).toBeVisible());
      yield* Effect.promise(() => tags.fill("#"));
      yield* Effect.promise(() =>
        expect(dialog.getByText("Name the tag")).toBeVisible()
      );
      yield* Effect.promise(() => tags.fill("東京"));
      yield* pressWhileComposing(browser, "Enter");
      yield* Effect.promise(() => expect(tags).toHaveValue("東京"));
      yield* Effect.promise(() => tags.press("Enter"));
      yield* Effect.promise(() => expect(tags).toHaveValue(""));
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove 東京")).toBeVisible()
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Cancel").click());

      // Opened again it starts over. Its save is slow, and the answer comes
      // when the dialog shows another folder.
      yield* edit("Fonts");
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove 東京")).toHaveCount(0)
      );
      const path = `/v1/folders/${fonts.id}`;
      const slow = yield* hold(browser, "PATCH", path);
      const sent: string[] = [];
      yield* Effect.promise(() =>
        browser.route({ method: "PATCH", url: `**${path}` }, (route) => {
          sent.push(route.request.postData ?? "");
          return route.fallback();
        })
      );
      yield* Effect.promise(() => name.fill("Type"));
      yield* Effect.promise(() => dialog.getByRole("button", "Save").click());
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      expect(sent.map((body) => JSON.parse(body))).toEqual([
        { color: null, name: "Type" },
      ]);
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(dialog).toHaveCount(0));
      yield* edit("Maps");
      slow.send();
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Type", { exact: true })).toBeVisible()
      );
      yield* Effect.promise(() => expect(name).toHaveValue("Maps"));
      yield* Effect.promise(() => name.fill("Atlas"));
      yield* Effect.promise(() => dialog.getByRole("button", "Save").click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Atlas", { exact: true })).toBeVisible()
      );
      const { rules } = yield* Effect.promise(() =>
        library.client.folders.get(fonts.id)
      );
      expect(rules?.autoTags).toEqual(["type"]);
    })
  ));

test("Enter saves a smart folder's search, but not with Shift or mid-word", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const { id } = yield* Effect.promise(() =>
        library.client.folders.create({
          kind: "smart",
          name: "Cities",
          query: "tag:cities",
        })
      );
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        screen.getByRole("button", "More for Cities").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Edit search…").click()
      );
      const dialog = screen.getByRole("dialog", "Edit smart folder");
      const search = dialog.getByLabel("Search", { exact: true });
      yield* Effect.promise(() => search.fill("tag:東京"));
      yield* pressWhileComposing(browser, "Enter");
      yield* Effect.promise(() => browser.keyboard.press("Shift+Enter"));
      yield* Effect.promise(() => search.fill("tag:東京"));
      expect(
        (yield* Effect.promise(() => library.client.folders.get(id))).query
      ).toBe("tag:cities");
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() => expect(dialog).toHaveCount(0));
      expect(
        (yield* Effect.promise(() => library.client.folders.get(id))).query
      ).toBe("tag:東京");
    })
  ));
