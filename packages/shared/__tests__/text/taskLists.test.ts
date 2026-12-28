import { describe, expect, test } from "bun:test";
import { noteTasks, sortedTaskOrder, withTask } from "../../text/taskLists";
import rows from "../fixtures/taskLists.json";

// Apple's and Android's TaskLists run these rows too.
test.each(rows.order)(
  "orders $checked with item $index toggled as $order",
  ({ checked, index, order }) => {
    expect(sortedTaskOrder(checked, index)).toEqual(order);
  }
);

describe("ticking a task", () => {
  test.each(rows.toggle)("$name", ({ line, markdown, result }) => {
    const task = noteTasks(markdown).find((each) => each.line === line);
    expect(
      task
        ? withTask(markdown, { checked: !task.checked, line, text: task.text })
        : null
    ).toBe(result);
  });

  test("finds the task by its words when its line has moved", () => {
    const note = "Groceries\n\n- [ ] Milk\n- [ ] Eggs";
    expect(withTask(note, { checked: true, line: 9, text: "Milk" })).toBe(
      "Groceries\n\n- [ ] Eggs\n- [x] Milk"
    );
    expect(withTask(note, { checked: true, line: 2, text: "Eggs" })).toBe(
      "Groceries\n\n- [ ] Milk\n- [x] Eggs"
    );
  });

  test("finds a formatted task by its plain words", () => {
    expect(
      withTask("- [ ] Buy **oat** [milk](https://a.example)", {
        checked: true,
        text: "buy oat milk",
      })
    ).toBe("- [x] Buy **oat** [milk](https://a.example)");
  });

  test("without a line, ticks the open one of two with the same text", () => {
    expect(
      withTask("- [x] Milk\n\nLater\n\n- [ ] Milk", {
        checked: true,
        text: "Milk",
      })
    ).toBe("- [x] Milk\n\nLater\n\n- [x] Milk");
  });

  test("leaves a note alone when the task is that way already", () => {
    const note = "- [x] A\r\n- [ ] B\n";
    expect(withTask(note, { checked: true, line: 0, text: "A" })).toBe(note);
  });

  test("answers null for a task the note doesn't have", () => {
    expect(
      withTask("- [ ] A", { checked: true, line: 0, text: "B" })
    ).toBeNull();
    expect(
      withTask("- [ ] A", { checked: true, line: 0, text: "" })
    ).toBeNull();
  });

  test("keeps a trailing line break and what follows the list", () => {
    expect(
      withTask("# L\n\n- [ ] A\n- [ ] B\n\nAfter\n", {
        checked: true,
        line: 2,
        text: "A",
      })
    ).toBe("# L\n\n- [ ] B\n- [x] A\n\nAfter\n");
    expect(
      withTask("- [ ] A\n- [ ] B\n", { checked: true, line: 0, text: "A" })
    ).toBe("- [ ] B\n- [x] A\n");
  });
});

test("knows each task's line and depth", () => {
  expect(
    noteTasks(
      "\n\nPlan\n- [ ] P\n\n  - [x] c\n    1. one\n- [ ] Q\n\ntext\n\n* [ ] R"
    )
  ).toEqual([
    { checked: false, depth: 0, line: 3, text: "P" },
    { checked: true, depth: 1, line: 5, text: "c" },
    { checked: false, depth: 0, line: 7, text: "Q" },
    { checked: false, depth: 0, line: 11, text: "R" },
  ]);
});
