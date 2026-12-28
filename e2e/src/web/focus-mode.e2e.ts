import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { getBlockEditor, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

const FOCUS_EDITOR =
  '[data-focus-editor] [role="textbox"][aria-label="Markdown content"]';

const wordCount = (text: string) => `${text.trim().split(/\s+/).length} words`;

test("Focus on an existing note: write, leave with Esc, and the edit saves", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const marker = generateTestContent("Focus note");
      const id = yield* library.create(marker);
      const cardDialog = yield* library.open(id);

      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+e"));
      const focus = screen.getByRole("dialog", "Focus");
      yield* Effect.promise(() => expect(focus).toBeVisible());
      yield* Effect.promise(() =>
        expect(focus.getByText(wordCount(marker))).toBeVisible()
      );
      const focusEditor = yield* getBlockEditor(focus);
      yield* goToEnd(browser, FOCUS_EDITOR);
      yield* Effect.promise(() =>
        focusEditor.pressSequentially(" written in focus")
      );

      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(focus).toBeHidden());
      yield* Effect.promise(() => expect(cardDialog).toBeVisible());
      yield* Effect.promise(() =>
        expect(cardDialog.getByRole("textbox", "Markdown content")).toHaveText(
          `${marker} written in focus`
        )
      );
      yield* Effect.promise(() => expect(cardDialog).toBeFocused());
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(id)))
          .toBe(`${marker} written in focus`)
      );

      yield* Effect.promise(() =>
        cardDialog.getByRole("button", "Focus").click()
      );
      yield* Effect.promise(() => expect(focus).toBeVisible());
      yield* goToEnd(browser, FOCUS_EDITOR);
      yield* getBlockEditor(focus).pipe(
        Effect.flatMap((value) =>
          Effect.promise(() => value.pressSequentially(" again"))
        )
      );
      yield* Effect.promise(() =>
        expect(
          focus.getByText(wordCount(`${marker} written in focus again`))
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        focus.getByRole("button", "Save", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(id)))
          .toBe(`${marker} written in focus again`)
      );
      yield* Effect.promise(() => expect(focus).toBeHidden());
      yield* Effect.promise(() =>
        expect(cardDialog.getByRole("textbox", "Markdown content")).toHaveText(
          `${marker} written in focus again`
        )
      );

      yield* Effect.promise(() =>
        cardDialog.getByRole("button", "Focus").click()
      );
      yield* Effect.promise(() => expect(focus).toBeVisible());
      yield* getBlockEditor(focus);
      yield* goToEnd(browser, FOCUS_EDITOR);
      yield* Effect.promise(() => browser.keyboard.press("Shift+ArrowLeft"));
      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+k"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("textbox", "Link URL")).toBeVisible()
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("textbox", "Link URL")).toBeHidden()
      );
      yield* Effect.promise(() => expect(focus).toBeVisible());

      yield* goToEnd(browser, FOCUS_EDITOR);
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() => browser.keyboard.type("/"));
      const slashMenu = screen.getByRole("listbox", "Formatting commands");
      yield* Effect.promise(() => expect(slashMenu).toBeVisible());
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(slashMenu).toBeHidden());
      yield* Effect.promise(() => expect(focus).toBeVisible());

      yield* getBlockEditor(focus).pipe(
        Effect.flatMap((value) => Effect.promise(() => value.focus()))
      );
      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+e"));
      yield* Effect.promise(() => expect(focus).toBeHidden());
      yield* Effect.promise(() => expect(cardDialog).toBeVisible());
    })
  ));

for (const how of ["mouse", "keyboard"] as const) {
  test(`Save in Focus by ${how} says so and closes, with the note already saved`, ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const marker = generateTestContent("Focus save");
        const id = yield* library.create(marker);
        const cardDialog = yield* library.open(id);
        yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+e"));
        const focus = screen.getByRole("dialog", "Focus");
        const editor = yield* getBlockEditor(focus);
        yield* goToEnd(browser, FOCUS_EDITOR);
        yield* Effect.promise(() => editor.pressSequentially(" kept"));
        // It saves itself after a pause, so Save has nothing left to send.
        yield* Effect.promise(() =>
          expect.poll(() => runSpec(library.read(id))).toBe(`${marker} kept`)
        );

        yield* Effect.promise(() =>
          how === "mouse"
            ? focus.getByRole("button", "Save", { exact: false }).click()
            : editor.press("ControlOrMeta+Enter")
        );
        yield* Effect.promise(() => expect(focus).toBeHidden());
        yield* Effect.promise(() => expect(cardDialog).toBeFocused());
        yield* Effect.promise(() =>
          expect(screen.getByText("Changes saved")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            cardDialog.getByRole("textbox", "Markdown content")
          ).toHaveText(`${marker} kept`)
        );
      })
    ));
}

test("the composer's Focus is the same Focus, and Save creates the card", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const marker = generateTestContent("Focus composer");
      const composer = screen.getByRole("group", "Markdown content editor");
      const listCards = () =>
        Effect.promise(() =>
          library.client.cards.list({ include: "content" })
        ).pipe(Effect.map((value) => value.items));
      const before = new Set((yield* listCards()).map((card) => card.id));
      const blocks = yield* getBlockEditor(composer);
      yield* Effect.promise(() => blocks.fill(marker));
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Focus")).toBeVisible()
      );

      yield* Effect.promise(() => blocks.press("ControlOrMeta+e"));
      const focus = screen.getByRole("dialog", "Focus");
      yield* Effect.promise(() => expect(focus).toBeVisible());
      yield* goToEnd(browser, FOCUS_EDITOR);
      yield* getBlockEditor(focus).pipe(
        Effect.flatMap((value) =>
          Effect.promise(() => value.pressSequentially(" finished"))
        )
      );
      yield* Effect.promise(() =>
        expect(focus.getByText(wordCount(`${marker} finished`))).toBeVisible()
      );

      yield* Effect.promise(() =>
        focus.getByRole("button", "Save", { exact: false }).click()
      );
      yield* Effect.promise(() => expect(focus).toBeHidden());
      yield* Effect.promise(() =>
        expect(
          screen
            .getByRole("main")
            .getByText(`${marker} finished`, { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      const created = () =>
        listCards().pipe(
          Effect.map((value) => value.filter((card) => !before.has(card.id)))
        );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              created().pipe(
                Effect.map((value) => value.map((card) => card.content))
              )
            )
          )
          .toEqual([`${marker} finished`])
      );
    })
  ));

test("a button's name and shortcut show on hover until it's pressed", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create(generateTestContent("Focus tooltip"));
      const cardDialog = yield* library.open(id);
      const button = cardDialog.getByRole("button", "Focus");
      const tooltip = browser.locator(
        '[data-slot="tooltip-content"][data-open]:has-text("Focus")'
      );

      yield* Effect.promise(() => button.hover());
      yield* Effect.promise(() => expect(tooltip).toBeVisible());
      yield* Effect.promise(() => button.click());
      yield* Effect.promise(() => expect(tooltip).toBeHidden());
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog", "Focus")).toBeVisible()
      );
    })
  ));
