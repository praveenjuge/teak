import { Effect } from "effect";
import { Marked } from "marked";
import { runSpec } from "../effect/suite";
import { describe } from "../helpers/test";
import {
  COMPOSER_EDITOR,
  DIALOG_EDITOR,
  getBlockEditor,
  goToEnd,
  pasteMarkdown,
} from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

const lexer = new Marked({ gfm: true });

const tableCells = (markdown: string) => {
  const table = lexer
    .lexer(markdown)
    .find((token) => token.type === "table") as
    | {
        header: { text: string }[];
        rows: { text: string }[][];
      }
    | undefined;
  return table
    ? [
        table.header.map((cell) => cell.text),
        ...table.rows.map((row) => row.map((cell) => cell.text)),
      ]
    : null;
};

describe("Tables in notes", { trace: "on", video: "retain-on-failure" }, () => {
  test("/table makes a table you fill with Tab, grow and trim from ⋯, and it reopens", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const marker = generateTestContent("Tables");
        const id = yield* library.create(marker);
        const dialog = yield* library.open(id);
        const editor = yield* getBlockEditor(dialog);
        yield* goToEnd(browser, DIALOG_EDITOR);
        yield* Effect.promise(() => editor.press("Enter"));
        yield* Effect.promise(() => editor.pressSequentially("/table"));
        yield* Effect.promise(() =>
          expect(
            screen
              .getByRole("listbox", "Formatting commands")
              .getByRole("option", "Table", {
                exact: false,
              })
          ).toBeVisible()
        );
        yield* Effect.promise(() => editor.press("Enter"));
        const table = dialog.getByRole("table");
        yield* Effect.promise(() => expect(table).toBeVisible());
        yield* Effect.promise(() =>
          expect(table.getByRole("columnheader")).toHaveCount(3)
        );
        yield* Effect.promise(() =>
          expect(table.getByRole("row")).toHaveCount(3)
        );

        for (const [index, text] of [
          "Plan",
          "Price",
          "Seats",
          "Free",
          "$0",
          "1",
          "Pro",
          "$8",
          "5",
        ].entries()) {
          if (index > 0) {
            yield* Effect.promise(() => editor.press("Tab"));
          }
          yield* Effect.promise(() => editor.pressSequentially(text));
        }
        yield* Effect.promise(() => editor.press("Tab"));
        yield* Effect.promise(() =>
          expect(table.getByRole("row")).toHaveCount(4)
        );
        yield* Effect.promise(() => editor.pressSequentially("Team"));

        yield* Effect.promise(() =>
          screen.getByRole("button", "Table options").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Add column right").click()
        );
        yield* Effect.promise(() =>
          expect(table.getByRole("columnheader")).toHaveCount(4)
        );
        yield* Effect.promise(() => editor.press("Tab"));
        yield* Effect.promise(() =>
          screen.getByRole("button", "Table options").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Delete column").click()
        );
        yield* Effect.promise(() =>
          expect(table.getByRole("columnheader")).toHaveCount(3)
        );

        yield* Effect.promise(() => editor.press("Alt+F10"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Table options")).toBeFocused()
        );
        yield* Effect.promise(() => browser.keyboard.press("Enter"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("menuitem", "Delete table")).toBeVisible()
        );
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() => expect(editor).toBeFocused());

        yield* Effect.promise(() => editor.press("ControlOrMeta+Enter"));
        const expected = [
          ["Plan", "Price", "Seats"],
          ["Free", "$0", "1"],
          ["Pro", "$8", "5"],
          ["Team", "", ""],
        ];
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              runSpec(
                library.read(id).pipe(Effect.map((value) => tableCells(value)))
              )
            )
            .toEqual(expected)
        );
        expect((yield* library.read(id)).startsWith(`${marker}\n\n|`)).toBe(
          true
        );

        const reopened = yield* library.open(id);
        yield* Effect.promise(() =>
          expect(reopened.getByRole("table")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            reopened.getByRole("cell", "Team", { exact: true })
          ).toBeVisible()
        );
      })
    ));

  test("a pasted GFM table becomes a table, and its tile reads as text", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const marker = generateTestContent("Pasted table");
        const markdown = `${marker}\n\n| Name | State |\n| --- | --- |\n| Alpha | Ready |`;
        const id = yield* library.create(markdown);
        const dialog = yield* library.open(id);
        yield* Effect.promise(() =>
          expect(dialog.getByRole("table")).toBeVisible()
        );
        expect(yield* library.read(id)).toBe(markdown);
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() =>
          expect(
            screen
              .getByRole("main")
              .getByText("Name · State / Alpha · Ready", { exact: false })
          ).toBeVisible()
        );

        const composer = screen.getByRole("group", "Markdown content editor");
        yield* pasteMarkdown(
          browser,
          COMPOSER_EDITOR,
          "| One | Two |\n| --- | --- |\n| 1 | 2 |"
        );
        yield* Effect.promise(() =>
          expect(composer.getByRole("table")).toBeVisible()
        );
      })
    ));
});
