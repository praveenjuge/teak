import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPathname, gotoApp } from "../helpers/app";
import { expect, generateTestContent, test } from "./fixtures";

const pathOf = (url: Promise<string>) =>
  runSpec(
    Effect.promise(() => url).pipe(Effect.map((value) => appPathname(value)))
  );

test("the command palette goes to folders and cards, and leaves the editor its ⌘K", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const marker = generateTestContent("Palette");
      yield* library.create(`${marker} card`);
      const folderName = `Palette folder ${Date.now()}`;
      yield* Effect.promise(() =>
        library.client.folders.create({ name: folderName })
      );

      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      const palette = screen.getByRole("dialog", "Command palette");
      const input = screen.getByRole(
        "combobox",
        "Search commands, folders and cards"
      );

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Text: ${marker} card`, { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );

      yield* press("ControlOrMeta+k");
      yield* Effect.promise(() => expect(palette).toBeVisible());
      yield* Effect.promise(() => expect(input).toBeFocused());
      yield* Effect.promise(() => input.pressSequentially(folderName));
      yield* Effect.promise(() =>
        expect(screen.getByRole("option", folderName)).toBeVisible()
      );
      yield* press("Enter");
      yield* Effect.promise(() => expect(palette).toBeHidden());
      yield* Effect.promise(() =>
        expect.poll(() => pathOf(browser.url())).toMatch(/^\/f\//)
      );
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder(`Search ${folderName}`)).toBeVisible()
      );

      yield* press("ControlOrMeta+k");
      yield* Effect.promise(() => input.pressSequentially(marker));
      const cardRow = screen.getByRole("option", `${marker} card`, {
        exact: false,
      });
      yield* Effect.promise(() =>
        expect(cardRow).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(cardRow).toHaveAttribute("data-highlighted", "")
      );
      yield* press("Enter");
      const cardModal = screen.getByRole("dialog", "Note");
      yield* Effect.promise(() =>
        expect(cardModal).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(
          cardModal.getByText(`${marker} card`, { exact: false }).first()
        ).toBeVisible()
      );
      expect(yield* Effect.promise(() => pathOf(browser.url()))).toMatch(
        /^\/f\//
      );
      expect(
        new URL(yield* Effect.promise(() => browser.url())).searchParams.get(
          "card"
        )
      ).toBe(library.ids[0]);

      yield* press("ControlOrMeta+k");
      yield* Effect.promise(() => expect(palette).toBeHidden());
      yield* press("Escape");

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Text: ${marker} card`, { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* press("/");
      const search = screen.getByRole("combobox", "Search everything");
      yield* Effect.promise(() => expect(search).toBeFocused());
      yield* press("ControlOrMeta+k");
      yield* Effect.promise(() => expect(palette).toBeVisible());
      yield* press("Escape");
      yield* Effect.promise(() => expect(palette).toBeHidden());
      yield* Effect.promise(() => expect(search).toBeFocused());

      yield* Effect.promise(() => search.fill(""));
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          return null;
        })
      );
      yield* press("n");
      const composer = screen.getByRole("textbox", "Markdown content", {
        exact: false,
      });
      yield* Effect.promise(() =>
        expect(composer).toBeFocused({ timeout: 30_000 })
      );
      yield* Effect.promise(() => composer.pressSequentially("a link"));
      yield* press("ControlOrMeta+a");
      yield* press("ControlOrMeta+k");
      yield* Effect.promise(() =>
        expect(screen.getByRole("textbox", "Link URL")).toBeVisible()
      );
      yield* Effect.promise(() => expect(palette).toBeHidden());
    })
  ));

test("Export in the palette opens Settings at its Export section", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/settings");
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Sign out")).toBeEnabled({
          timeout: 30_000,
        })
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("progressbar", "Cards used")).toBeVisible({
          timeout: 30_000,
        })
      );
      const input = screen.getByRole(
        "combobox",
        "Search commands, folders and cards"
      );
      // Settings is server-rendered, so its key listener can still be wiring up.
      // The key toggles the palette, so it is pressed only while no palette is on
      // the page, opening or closing; a press then would close the one opening.
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              runSpec(
                Effect.gen(function* () {
                  if ((yield* Effect.promise(() => input.count())) === 0) {
                    yield* Effect.promise(() =>
                      browser.keyboard.press("ControlOrMeta+k")
                    );
                  }
                  return yield* Effect.tryPromise(() =>
                    expect(input).toBeVisible({ timeout: 1000 })
                  ).pipe(Effect.isSuccess);
                })
              ),
            { timeout: 30_000 }
          )
          .toBe(true)
      );
      yield* Effect.promise(() => input.pressSequentially("export"));
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("region", "Export")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.gen(function* () {
                const url = yield* Effect.promise(() => browser.url());
                const { hash, search } = new URL(url);
                return `${appPathname(url)}${search}${hash}`;
              })
            )
          )
          .toBe("/settings/data#export")
      );
    })
  ));

test("an old Settings dialog link opens the page that replaced it", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/settings?dialog=import");
      yield* Effect.promise(() =>
        expect(screen.getByRole("region", "Import")).toBeVisible({
          timeout: 30_000,
        })
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => browser.url()).pipe(
                Effect.map((value) => appPathname(value))
              )
            )
          )
          .toBe("/settings/data")
      );
    })
  ));

test("keys typed while the palette is still loading stay out of the library", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      const held: (() => void)[] = [];
      yield* Effect.promise(() =>
        browser.route(/CommandPalette-.*\.js/u, (route) =>
          runSpec(
            Effect.gen(function* () {
              yield* Effect.callback<void>((resume) => {
                held.push(() => resume(Effect.void));
              });
              yield* Effect.promise(() => route.fallback());
            })
          )
        )
      );
      yield* gotoApp(browser, "/tags");
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      yield* press("ControlOrMeta+k");
      yield* Effect.promise(() =>
        expect.poll(() => held.length).toBeGreaterThan(0)
      );
      yield* press("g");
      yield* press("f");
      for (const send of held.splice(0)) {
        send();
      }
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog", "Command palette")).toBeVisible()
      );
      expect(yield* Effect.promise(() => pathOf(browser.url()))).toBe("/tags");
      yield* press("Escape");
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog", "Command palette")).toBeHidden()
      );
      yield* press("g");
      yield* press("f");
      yield* Effect.promise(() =>
        expect.poll(() => pathOf(browser.url())).toBe("/favorites")
      );
    })
  ));
