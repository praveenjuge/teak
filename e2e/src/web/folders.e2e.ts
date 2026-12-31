import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import {
  appPathname,
  expectVault,
  gotoApp,
  onScreenText,
} from "../helpers/app";
import { hold, refuse } from "../helpers/answers";
import { pressWhileComposing } from "../helpers/page-hooks";
import { expect, test } from "./fixtures";

const FIRST_CARD = "Good design is as little design as possible";
const SECOND_CARD = "Welcome to Teak, a home for everything";

const pathOf = (url: Promise<string>) =>
  Effect.promise(() => url).pipe(Effect.map((value) => appPathname(value)));

test("create a folder, fill it from a selection, rename and delete it", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });

      yield* Effect.promise(() =>
        screen.getByRole("button", "New folder").first().click()
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").fill("Reading")
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").press("Enter")
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Reading")).toBeVisible()
      );

      yield* Effect.promise(() =>
        screen.getByRole("button", "New folder").first().click()
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").fill("reading")
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("A folder with this name already exists")
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").press("Escape")
      );
      yield* Effect.promise(() =>
        expect(screen.getByLabel("New folder name")).toHaveCount(0)
      );

      yield* Effect.promise(() =>
        screen.getByText(FIRST_CARD, { exact: false }).secondaryTap()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Select", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByText(SECOND_CARD, { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("2 cards selected", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "More actions").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Add to folder…").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("option", "Reading", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Added 2 cards to Reading", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );

      yield* Effect.promise(() => screen.getByRole("link", "Reading").click());
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search Reading")).toBeVisible()
      );
      expect(yield* pathOf(browser.url())).toMatch(/^\/f\//);
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Reading")).toHaveAttribute(
          "aria-current",
          "page"
        )
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("2 cards")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(onScreenText(screen, FIRST_CARD)).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(onScreenText(screen, SECOND_CARD)).toBeVisible()
      );

      yield* Effect.promise(() =>
        screen.getByRole("button", "More for Reading").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Edit…").click()
      );
      const rename = screen.getByRole("dialog", "Edit folder");
      yield* Effect.promise(() =>
        rename.getByLabel("Name").fill("Reading list")
      );
      yield* Effect.promise(() => rename.getByRole("button", "Save").click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Reading list")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search Reading list")).toBeVisible()
      );

      yield* Effect.promise(() =>
        screen.getByRole("button", "More for Reading list").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Delete").click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Deleted “Reading list”", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(browser).toHaveURL(/\/$/));
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Everything")).toHaveAttribute(
          "aria-current",
          "page"
        )
      );
      yield* Effect.promise(() =>
        browser
          .locator('[data-slot="toast"]')
          .filter({ hasText: "Deleted “Reading list”" })
          .getByRole("button", "Undo")
          .click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("link", "Reading list").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("2 cards")).toBeVisible()
      );

      // Dragging a card onto a folder in the sidebar adds it there. A headless
      // browser can't drag with the pointer, so send the drag events the card
      // and the folder exchange.
      yield* Effect.promise(() =>
        screen.getByRole("link", "Everything").click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByPlaceholder("Search everything", { visible: true })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText(FIRST_CARD, { exact: false }).first()
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        browser.evaluate(
          ([first, second]) => {
            const card = [
              ...document.querySelectorAll<HTMLElement>("[data-card-id]"),
            ].find(
              (element) =>
                !(
                  element.textContent?.includes(first) ||
                  element.textContent?.includes(second)
                )
            );
            const folder = [...document.querySelectorAll("a")].find(
              (anchor) => anchor.textContent?.trim() === "Reading list"
            );
            if (!(card && folder)) {
              throw new Error("No card to drag or no folder to drop on");
            }
            const data = new DataTransfer();
            const fire = (target: Element, type: string) =>
              target.dispatchEvent(
                new DragEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  dataTransfer: data,
                })
              );
            fire(card, "dragstart");
            fire(folder, "dragenter");
            fire(folder, "dragover");
            fire(folder, "drop");
            fire(card, "dragend");
            return null;
          },
          [FIRST_CARD, SECOND_CARD] as [string, string]
        )
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Added 1 card to Reading list", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        screen.getByRole("link", "Reading list").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("3 cards")).toBeVisible()
      );
    })
  ));

test("save a search as a smart folder; a card saved later shows up live", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const create = (content: string, tags: string[]) =>
        library.create(content, { tags });
      yield* create("Smart folder first match", ["smartfolder"]);
      yield* create("Smart folder other card", ["elsewhere"]);

      yield* gotoApp(browser, "/?q=tag%3Asmartfolder");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", ": Smart folder first match", {
            exact: false,
          })
        ).toBeVisible({ timeout: 30_000 })
      );

      yield* Effect.promise(() => screen.getByRole("button", /^View/).click());
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Save as smart folder…").click()
      );
      const save = screen.getByRole("dialog", "Save as smart folder");
      yield* Effect.promise(() =>
        expect(save.getByLabel("Search", { exact: true })).toHaveValue(
          "tag:smartfolder"
        )
      );
      yield* Effect.promise(() => save.getByLabel("Name").fill("Smart picks"));
      yield* Effect.promise(() =>
        save.getByRole("button", "Save smart folder").click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Saved “Smart picks”", { exact: false })
        ).toBeVisible()
      );

      yield* Effect.promise(() =>
        screen.getByRole("link", "Smart picks").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search Smart picks")).toBeVisible()
      );
      expect(yield* pathOf(browser.url())).toMatch(/^\/f\//);
      yield* Effect.promise(() =>
        expect(onScreenText(screen, "Smart folder first match")).toBeVisible({
          timeout: 30_000,
        })
      );
      yield* Effect.promise(() =>
        expect(
          onScreenText(screen, "Smart folder other card")
        ).not.toBeVisible()
      );

      yield* create("Smart folder live match", ["smartfolder"]);
      yield* Effect.promise(() =>
        expect(onScreenText(screen, "Smart folder live match")).toBeVisible({
          timeout: 30_000,
        })
      );

      yield* Effect.promise(() =>
        screen
          .getByText("Smart folder live match", { exact: false, visible: true })
          .secondaryTap()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Select", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "More actions").click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("menuitem", "Remove from Smart picks")
        ).not.toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Add to folder…").click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("option", "Smart picks", { exact: false })
        ).not.toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByLabel("Search folders").press("Escape")
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "Cancel selection").click()
      );

      yield* Effect.promise(() =>
        screen.getByRole("button", "Edit search").first().click()
      );
      const edit = screen.getByRole("dialog", "Edit smart folder");
      yield* Effect.promise(() =>
        edit.getByLabel("Search", { exact: true }).fill("folder:")
      );
      yield* Effect.promise(() =>
        expect(edit.getByRole("button", "Save")).toBeDisabled()
      );
      yield* Effect.promise(() =>
        expect(edit.getByRole("alert")).not.toBeVisible()
      );
      yield* Effect.promise(() =>
        edit.getByLabel("Search", { exact: true }).fill("tag:nothing-here")
      );
      yield* Effect.promise(() => edit.getByRole("button", "Save").click());
      yield* Effect.promise(() =>
        expect(
          screen.getByText("No cards match this smart folder.")
        ).toBeVisible({ timeout: 30_000 })
      );
    })
  ));

test("a card's folders: the keys pick or create one, and a refused check goes back", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Filed by keyboard");
      const make = (name: string) =>
        Effect.promise(() => library.client.folders.create({ name }));
      const fonts = yield* make("Fonts");
      const maps = yield* make("Maps");
      const foldersOf = () =>
        library.client.cards.get(id).then(({ folderIds }) => folderIds);
      yield* gotoApp(browser, "/");
      const card = screen.getByText("Filed by keyboard", { exact: false });
      yield* Effect.promise(() => card.secondaryTap());
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Select", { exact: false }).click()
      );
      const pick = Effect.gen(function* () {
        yield* Effect.promise(() =>
          screen.getByRole("button", "More actions").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Add to folder…").click()
        );
      });
      const find = screen.getByLabel("Search folders");
      const highlighted = () =>
        browser.evaluate(
          () =>
            document.getElementById(
              document.activeElement?.getAttribute("aria-activedescendant") ??
                ""
            )?.textContent ?? ""
        );
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      // Up from the first match wraps to Create.
      yield* pick;
      yield* Effect.promise(() => find.fill("Fo"));
      yield* Effect.promise(() => expect.poll(highlighted).toContain("Fonts"));
      yield* press("ArrowUp");
      yield* Effect.promise(() =>
        expect.poll(highlighted).toContain("Create folder “Fo”")
      );
      yield* pressWhileComposing(browser, "Enter");
      yield* press("Enter");
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Added 1 card to Fo", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      const { items } = yield* Effect.promise(() =>
        library.client.folders.list()
      );
      const fo = items.find(({ name }) => name === "Fo");
      yield* Effect.promise(() =>
        expect.poll(foldersOf).toEqual([fo?.id ?? "no folder Fo"])
      );

      yield* Effect.promise(() => card.secondaryTap());
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Add to folder…").click()
      );
      const dialog = screen.getByRole("dialog", "Folders");
      const box = (name: string) =>
        dialog.getByRole("button", name, { exact: true });
      const shows = (name: string, checked: boolean) =>
        Effect.promise(() =>
          expect(box(name)).toHaveAttribute("aria-pressed", String(checked))
        );
      yield* shows("Fo", true);
      yield* shows("Maps", false);
      yield* Effect.promise(() => box("Maps").click());
      yield* shows("Maps", true);
      yield* Effect.promise(() => expect.poll(foldersOf).toContain(maps.id));
      const outage = yield* refuse(
        browser,
        "PUT",
        `/v1/cards/${id}/folders`,
        400
      );
      yield* Effect.promise(() => box("Fonts").click());
      yield* Effect.promise(() =>
        expect(dialog.getByRole("alert")).toBeVisible()
      );
      yield* shows("Fonts", false);
      yield* shows("Maps", true);
      yield* outage.works;
      expect(yield* Effect.promise(foldersOf)).not.toContain(fonts.id);
    })
  ));

test("the next folder can be named while the last is still being saved", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const add = screen.getByRole("button", "New folder").first();
      const name = screen.getByLabel("New folder name");
      const folders = Effect.promise(() => library.client.folders.list()).pipe(
        Effect.map(({ items }) => items.map((folder) => folder.name))
      );

      const slow = yield* hold(browser, "POST", "/v1/folders");
      yield* Effect.promise(() => add.click());
      yield* Effect.promise(() => name.fill("Reading"));
      yield* Effect.promise(() => name.press("Enter"));
      yield* Effect.promise(() => add.click());
      yield* Effect.promise(() => expect(name).toHaveValue(""));
      yield* Effect.promise(() => expect(name).toBeFocused());
      yield* Effect.promise(() => name.fill("Watching"));
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      slow.send();
      yield* Effect.promise(() =>
        expect.poll(() => runSpec(folders)).toContain("Reading")
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Reading")).toBeVisible()
      );
      yield* Effect.promise(() => expect(name).toHaveValue("Watching"));

      // Enter while the last one is saved is remembered.
      yield* Effect.promise(() => name.press("Enter"));
      yield* Effect.promise(() => add.click());
      yield* Effect.promise(() => name.fill("Cooking"));
      yield* Effect.promise(() => name.press("Enter"));
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      slow.send();
      yield* Effect.promise(() =>
        expect.poll(() => runSpec(folders)).toContain("Watching")
      );
      slow.stop();
      yield* Effect.promise(() =>
        expect.poll(() => runSpec(folders)).toContain("Cooking")
      );
      yield* Effect.promise(() => expect(name).toHaveCount(0));
    })
  ));
