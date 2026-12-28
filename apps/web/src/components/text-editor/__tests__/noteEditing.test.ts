import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const {
  attach,
  caretAt,
  caretToEnd,
  closeAfterEach,
  enter,
  paste,
  press,
  settle,
  textIn,
  type,
} = await import("./attachEditor");
const { deleteBackward, selectAll } = await import("../note/edits");
const { blocksText } = await import("../note/fragments");
const { isLiteral, openNote } = await import("../note/noteMarkdown");
closeAfterEach();
afterAll(() => GlobalRegistrator.unregister());

test("opening and selecting a note rewrites nothing", () => {
  const { editor, reports } = attach({
    value: "## Title\r\n\r\n__Bold__  \r\nNext\r\n\r\n* One\r\n* Two\r\n",
  });
  press(editor.dom, "a", { ctrlKey: true });
  editor.run(selectAll);
  expect(reports.changed).not.toHaveBeenCalled();
});

test("an edit leaves the lists and code around it as they were", () => {
  const value =
    "# Title\n\n- Parent\n  - Child\n\n```ts\nconst code = '<script>';\n```\n\nLast";
  const { editor, reports } = attach({ value });
  caretToEnd(editor);
  expect(isLiteral(editor.state().blocks)).toBe(false);
  type(editor, " edited");
  expect(reports.changed).toHaveBeenLastCalledWith(`${value} edited`);
});

test.each([
  [
    "front matter, a picture and a reference link",
    "---\ntitle: Source\n---\n\n![Private](https://private.example/image.png)\n\n[label][ref]\n\n[ref]: https://example.com",
  ],
  ["an aligned table", "| Name | State |\n| :--- | ---: |\n| Alpha | Ready |"],
])("a note with %s is edited as its own text", (_name, value) => {
  const { editor, element, reports } = attach({ value });
  expect(textIn(editor)).toBe(value);
  expect(element.querySelector(".note-editor :is(img, script, table)")).toBe(
    null
  );
  caretToEnd(editor);
  enter(editor);
  type(editor, "Edited");
  expect(reports.changed).toHaveBeenLastCalledWith(`${value}\nEdited`);
});

test("a literal note takes a pasted link and HTML as text", () => {
  const { editor, element, reports } = attach({
    value: "---\ntitle: Literal note\n---\n\nBody",
  });
  const html =
    '<img src="https://private.example/image.png" onerror="alert(1)">';
  editor.run(selectAll);
  paste(editor, "https://example.com");
  caretToEnd(editor);
  enter(editor);
  paste(editor, html);
  expect(element.querySelector(".note-editor :is(a, img)")).toBeNull();
  expect(reports.changed).toHaveBeenLastCalledWith(
    `https://example.com\n${html}`
  );
});

it.live("a note stops at 512 KiB of UTF-8, and keeps what it holds", () =>
  Effect.gen(function* () {
    const almost = `${"é".repeat(256 * 1024 - 1)}a`;
    const { editor, reports } = attach({ value: almost });
    caretToEnd(editor);
    type(editor, "x");
    expect(textIn(editor)).toBe(`${almost}x`);
    expect(reports.limitExceeded).not.toHaveBeenCalled();
    type(editor, "y");
    yield* Effect.promise(() => settle());
    expect(textIn(editor)).toBe(`${almost}x`);
    expect(reports.limitExceeded).toHaveBeenCalledTimes(1);
  })
);

test("the caret stays put when the note changes elsewhere", () => {
  const { editor, options, reports, show } = attach({
    value: "First\n\nSecond line",
  });
  caretAt(editor, "First|");
  show({ ...options, value: "First\n\nSecond line, changed elsewhere" });
  type(editor, " typed");
  expect(reports.changed).toHaveBeenLastCalledWith(
    "First typed\n\nSecond line, changed elsewhere"
  );
});

test("angle brackets and ampersands are saved as typed", () => {
  const { editor, reports } = attach({ value: "Brackets" });
  caretToEnd(editor);
  type(editor, " a > b & c < d");
  expect(reports.changed).toHaveBeenLastCalledWith("Brackets a > b & c < d");
  enter(editor);
  type(editor, "> ");
  expect(editor.dom.querySelector("blockquote")).not.toBeNull();
  // Undo takes back the quote, not the characters that made it.
  press(editor.dom, "z", { ctrlKey: true });
  type(editor, "quote");
  expect(reports.changed).toHaveBeenLastCalledWith(
    "Brackets a > b & c < d\n\n\\> quote"
  );
});

test("a note an older version saved with entities opens as its text", () => {
  expect(textIn(attach({ value: "&gt; old quote" }).editor)).toBe(
    "> old quote"
  );
});

test("a blank line at the end has reached the owner by the save key", () => {
  const { editor, reports } = attach({ value: "Note" });
  caretToEnd(editor);
  enter(editor);
  press(editor.dom, "Enter", { ctrlKey: true });
  expect(reports.save).toHaveBeenCalledTimes(1);
  expect(reports.changed).toHaveBeenLastCalledWith("Note\n\n");
});

test("undo and redo take typing back and forth", () => {
  const { editor, reports } = attach({ value: "First\n\nSecond" });
  caretToEnd(editor);
  type(editor, " edited");
  press(editor.dom, "z", { ctrlKey: true });
  expect(reports.changed).toHaveBeenLastCalledWith("First\n\nSecond");
  press(editor.dom, "z", { ctrlKey: true, shiftKey: true });
  expect(reports.changed).toHaveBeenLastCalledWith("First\n\nSecond edited");
});

it.live("every formatting command shows an icon", () =>
  Effect.gen(function* () {
    const { editor } = attach();
    type(editor, "/");
    yield* Effect.promise(() => settle());
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.length).toBeGreaterThan(10);
    expect(options.filter((option) => !option.querySelector("svg"))).toEqual(
      []
    );
  })
);

// Whatever is typed, the saved Markdown opens as the note that was on screen.
test("notes made of random keys save and open as they were", () => {
  const keys = [
    ...'ab1 .-*_`#>[]()|~\\<&!+="é日',
    "**",
    "- ",
    "# ",
    "1. ",
    "[ ] ",
    "> ",
    "https://a.b/c_d ",
    "Enter",
    "Enter",
    "Backspace",
    "Tab",
    "Bold",
  ];
  let seed = 7;
  const next = (below: number) => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return Math.floor((seed / 2 ** 32) * below);
  };
  const words = (blocks: Parameters<typeof blocksText>[0]) =>
    blocksText(blocks).replace(/\s+/gu, " ").trim();
  for (let note = 0; note < 60; note += 1) {
    const { close, editor } = attach();
    const pressed: string[] = [];
    for (let count = next(40); count >= 0; count -= 1) {
      const key = keys[next(keys.length)];
      pressed.push(key);
      if (key === "Enter") {
        enter(editor);
      } else if (key === "Bold") {
        press(editor.dom, "b", { ctrlKey: true });
      } else if (key === "Backspace") {
        editor.run(deleteBackward);
      } else if (key === "Tab") {
        press(editor.dom, key);
      } else {
        type(editor, key);
      }
      const { blocks } = editor.state();
      expect({ pressed, text: words(openNote(editor.markdown())) }).toEqual({
        pressed,
        text: words(blocks),
      });
    }
    close();
  }
});
