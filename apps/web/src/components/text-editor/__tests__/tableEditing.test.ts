import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { attach, caretAt, closeAfterEach, enter, paste, press, textIn, type } =
  await import("./attachEditor");
const { insertTable } = await import("../note/blockEdits");
const { cellAt, startOf } = await import("../note/edits");
const { isGroup, leavesOf } = await import("../note/note");
const { MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, tableActions, tableEdits } =
  await import("../tableEditing");
closeAfterEach();
afterAll(() => GlobalRegistrator.unregister());

type Attached = ReturnType<typeof attach>["editor"];

const table = (rows: string[][]) =>
  [
    `| ${rows[0].join(" | ")} |`,
    `| ${rows[0].map(() => "---").join(" | ")} |`,
    ...rows.slice(1).map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");

const tidy = (markdown: string) =>
  markdown
    .split("\n")
    .map((line) =>
      line.startsWith("|")
        ? line.replace(/ +/g, " ").replace(/-{3,}/g, "---")
        : line
    )
    .join("\n");

const cell = (editor: Attached) => {
  const { blocks, head } = editor.state();
  const at = cellAt(blocks, head.leaf);
  if (!at) {
    throw new Error("The caret isn't in a table");
  }
  return at;
};

/** Puts the caret at the start of a cell of the note's first table. */
const caretIn = (editor: Attached, row: number, column: number) => {
  const { blocks } = editor.state();
  const found = blocks
    .filter(isGroup)
    .find(({ type: kind }) => kind === "table");
  const line = found?.children[row];
  const place = line && isGroup(line) ? line.children[column] : undefined;
  if (!place) {
    throw new Error(`No cell at ${row}, ${column}`);
  }
  editor.select(startOf(leavesOf([place])[0]));
};

const twoByTwo = table([
  ["A", "B"],
  ["1", "2"],
]);

test("/table in a list item goes after the list, which stays whole", () => {
  const { editor } = attach({ value: "- First\n- Second" });
  caretAt(editor, "First|");
  editor.run(insertTable(3, 3));
  expect(cell(editor)).toMatchObject({ column: 0, row: 0 });
  type(editor, "Name");
  expect(tidy(editor.markdown())).toBe(
    tidy(
      `- First\n- Second\n\n${table([
        ["Name", "", ""],
        ["", "", ""],
        ["", "", ""],
      ])}`
    )
  );
});

describe("pasting into a cell", () => {
  test.each([
    [
      "lines become one line of the cell",
      " one\ntwo\n\nthree",
      "1 one two three",
    ],
    ["a paragraph's lines do too", " one\ntwo\nthree", "1 one two three"],
    [
      "one paragraph keeps its formatting",
      " **bold** and [Teak](https://teakvault.com)",
      "1 **bold** and [Teak](https://teakvault.com)",
    ],
  ])("%s", (_name, pasted, saves) => {
    const { editor } = attach({ value: table([["A"], ["1"]]) });
    caretAt(editor, "1|");
    paste(editor, pasted);
    expect(tidy(editor.markdown())).toBe(tidy(table([["A"], [saves]])));
  });

  test("a pasted table goes after the table, which stays whole", () => {
    const { editor } = attach({
      value: `${table([["A"], ["1"]])}\n\nAfter`,
    });
    caretAt(editor, "1|");
    paste(editor, table([["X"], ["2"]]));
    expect(tidy(editor.markdown())).toBe(
      tidy(`${table([["A"], ["1"]])}\n\n${table([["X"], ["2"]])}\n\nAfter`)
    );
  });
});

describe("keys", () => {
  test("Enter never splits a cell", () => {
    const { editor } = attach({ value: twoByTwo });
    caretAt(editor, "1|");
    enter(editor);
    expect(cell(editor)).toMatchObject({ column: 0, row: 2 });
    expect(cell(editor).rows).toHaveLength(3);
  });

  test("Backspace removes a table whose cells are all empty", () => {
    const { editor } = attach({
      value: `Before\n\n${table([
        ["", ""],
        ["", ""],
      ])}`,
    });
    caretIn(editor, 0, 0);
    expect(press(editor.dom, "Backspace")).toBe(false);
    expect(textIn(editor).trim()).toBe("Before");
    expect(editor.markdown()).not.toContain("|");
  });

  test("Backspace in an empty cell of a table with text leaves the table", () => {
    const value = table([
      ["A", ""],
      ["", ""],
    ]);
    const { editor } = attach({ value });
    caretIn(editor, 0, 1);
    press(editor.dom, "Backspace");
    expect(tidy(editor.markdown())).toBe(tidy(value));
  });
});

describe("the ⋯ menu", () => {
  test.each([
    ["addColumnAfter", 0, 1],
    ["addColumnBefore", 1, 1],
    ["addRowAfter", 0, 1],
    ["addRowBefore", 0, 2],
  ] as const)(
    "the caret stays in its cell through %s",
    (action, column, row) => {
      const { editor } = attach({ value: twoByTwo });
      caretAt(editor, "1|");
      editor.run(tableEdits[action]);
      type(editor, "!");
      expect(cell(editor)).toMatchObject({ column, row });
      expect(editor.markdown()).toContain("1!");
    }
  );

  const disabledIn = (editor: Attached) =>
    Object.fromEntries(
      tableActions(cell(editor)).map((item) => [item.action, item.disabled])
    );

  test("the header row can't move or go, and the last column can't go", () => {
    const { editor } = attach({ value: table([["A"], ["1"]]) });
    caretIn(editor, 0, 0);
    expect(disabledIn(editor)).toEqual({
      addColumnAfter: undefined,
      addColumnBefore: undefined,
      addRowAfter: undefined,
      addRowBefore: "The header row stays the first row",
      deleteColumn: "Delete the table to remove its last column",
      deleteRow: "The header row can't be deleted",
      deleteTable: undefined,
    });
  });

  test(`at ${MAX_TABLE_COLUMNS} columns and ${MAX_TABLE_ROWS} rows nothing can be added`, () => {
    const header = Array.from({ length: MAX_TABLE_COLUMNS }, (_, i) => `H${i}`);
    const rows = Array.from({ length: MAX_TABLE_ROWS - 1 }, (_, r) =>
      header.map((_name, c) => `${r}.${c}`)
    );
    const { editor } = attach({ value: table([header, ...rows]) });
    caretIn(editor, 5, 5);
    expect(disabledIn(editor)).toMatchObject({
      addColumnAfter: "Tables can have up to 20 columns",
      addColumnBefore: "Tables can have up to 20 columns",
      addRowAfter: "Tables can have up to 200 rows",
      addRowBefore: "Tables can have up to 200 rows",
    });

    caretIn(editor, MAX_TABLE_ROWS - 1, MAX_TABLE_COLUMNS - 1);
    expect(press(editor.dom, "Tab")).toBe(false);
    enter(editor);
    expect(cell(editor).rows).toHaveLength(MAX_TABLE_ROWS);
  });
});
