import { expect, test } from "bun:test";
import { cardTileText } from "../../cards/cardTileText";
import { withTask } from "../../text/taskLists";

const tile = (content: string) => cardTileText({ content, type: "text" });

test("a note with tasks comes line by line, under its heading", () => {
  expect(
    tile(
      "# Trip\n\nBefore we go:\n\n- [x] Book **train**\n  - [ ] Seats\n- [ ] Pack"
    )
  ).toMatchObject({
    heading: "Trip",
    rows: [
      { text: "Before we go:" },
      { checked: true, line: 4, name: "Book **train**", text: "Book train" },
      { checked: false, depth: 1, line: 5, text: "Seats" },
      { checked: false, line: 6, text: "Pack" },
    ],
  });
});

test("a note that starts with a task keeps it as a task, not a heading", () => {
  const text = tile("- [ ] Milk\n- [ ] Eggs");
  expect(text?.heading).toBeUndefined();
  expect(text?.rows).toEqual([
    { checked: false, line: 0, text: "Milk" },
    { checked: false, line: 1, text: "Eggs" },
  ]);
});

test("a note without tasks, or with them only in code, has no rows", () => {
  expect(tile("Plan\n\n- one\n- two")?.rows).toBeUndefined();
  expect(tile("Plan\n\n```\n- [ ] A\n```")?.rows).toBeUndefined();
});

test("every task a tile shows can be ticked in the 1,200 characters a grid page keeps", () => {
  const long = `- [ ] ${"word ".repeat(70)}`;
  const content = Array.from({ length: 9 }, (_, at) => `${long}${at}`).join(
    "\n"
  );
  const rows = tile(content)?.rows ?? [];
  expect(rows.length).toBeGreaterThan(1);
  for (const row of rows) {
    const task = "line" in row ? row : null;
    expect(
      task &&
        withTask(content.slice(0, 1200), {
          checked: true,
          line: task.line,
          text: task.name ?? task.text,
        })
    ).toContain("- [x]");
  }
});
