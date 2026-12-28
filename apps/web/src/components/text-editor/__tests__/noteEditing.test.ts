import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import type { Editor } from "@tiptap/core";
import { Effect } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { attach, closeAfterEach, press, settle } =
  await import("./attachEditor");
closeAfterEach();
afterAll(() => GlobalRegistrator.unregister());

/** Keys as the browser gives them, so typing rules such as `> ` run. */
const type = ({ view }: Editor, text: string) => {
  for (const character of text) {
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(character, from, to);
    const taken = view.someProp("handleTextInput", (handle) =>
      handle(view, from, to, character, insert)
    );
    if (!taken) {
      view.dispatch(insert());
    }
  }
};

const paste = ({ view }: Editor, text: string, html = "") => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  clipboardData.setData("text/html", html);
  view.dom.dispatchEvent(
    new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData,
    })
  );
};

const toEnd = (editor: Editor) =>
  editor.commands.setTextSelection(editor.state.doc.content.size);

test("opening and selecting a note rewrites nothing", () => {
  const { editor, reports } = attach({
    value: "## Title\r\n\r\n__Bold__  \r\nNext\r\n\r\n* One\r\n* Two\r\n",
  });
  press(editor.view.dom, "a", { ctrlKey: true });
  editor.commands.selectAll();
  expect(reports.changed).not.toHaveBeenCalled();
});

test("an edit leaves the lists and code around it as they were", () => {
  const value =
    "# Title\n\n- Parent\n  - Child\n\n```ts\nconst code = '<script>';\n```\n\nLast";
  const { editor, reports } = attach({ value });
  toEnd(editor);
  expect(editor.isActive("literalMarkdown")).toBe(false);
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
  expect(editor.getText()).toBe(value);
  expect(element.querySelector(".ProseMirror :is(img, script, table)")).toBe(
    null
  );
  toEnd(editor);
  press(editor.view.dom, "Enter");
  type(editor, "Edited");
  expect(reports.changed).toHaveBeenLastCalledWith(`${value}\nEdited`);
});

test("a literal note takes a pasted link and HTML as text", () => {
  const { editor, element, reports } = attach({
    value: "---\ntitle: Literal note\n---\n\nBody",
  });
  const html =
    '<img src="https://private.example/image.png" onerror="alert(1)">';
  editor.commands.selectAll();
  paste(editor, "https://example.com");
  toEnd(editor);
  press(editor.view.dom, "Enter");
  paste(editor, html);
  expect(element.querySelector(".ProseMirror :is(a, img)")).toBeNull();
  expect(reports.changed).toHaveBeenLastCalledWith(
    `https://example.com\n${html}`
  );
});

it.live("a note stops at 512 KiB of UTF-8, and keeps what it holds", () =>
  Effect.gen(function* () {
    const almost = `${"é".repeat(256 * 1024 - 1)}a`;
    const { editor, reports } = attach({ value: almost });
    toEnd(editor);
    type(editor, "x");
    expect(editor.getText()).toBe(`${almost}x`);
    expect(reports.limitExceeded).not.toHaveBeenCalled();
    type(editor, "y");
    yield* Effect.promise(() => settle());
    expect(editor.getText()).toBe(`${almost}x`);
    expect(reports.limitExceeded).toHaveBeenCalledTimes(1);
  })
);

test("the caret stays put when the note changes elsewhere", () => {
  const { editor, options, reports, show } = attach({
    value: "First\n\nSecond line",
  });
  editor.commands.setTextSelection("First".length + 1);
  show({ ...options, value: "First\n\nSecond line, changed elsewhere" });
  type(editor, " typed");
  expect(reports.changed).toHaveBeenLastCalledWith(
    "First typed\n\nSecond line, changed elsewhere"
  );
});

test("angle brackets and ampersands are saved as typed", () => {
  const { editor, reports } = attach({ value: "Brackets" });
  toEnd(editor);
  type(editor, " a > b & c < d");
  expect(reports.changed).toHaveBeenLastCalledWith("Brackets a > b & c < d");
  press(editor.view.dom, "Enter");
  type(editor, "> ");
  expect(editor.isActive("blockquote")).toBe(true);
  // Undo takes back the quote, not the characters that made it.
  press(editor.view.dom, "z", { ctrlKey: true });
  type(editor, "quote");
  expect(reports.changed).toHaveBeenLastCalledWith(
    "Brackets a > b & c < d\n\n\\> quote"
  );
});

test("a note an older version saved with entities opens as its text", () => {
  expect(attach({ value: "&gt; old quote" }).editor.getText()).toBe(
    "> old quote"
  );
});

test("a blank line at the end has reached the owner by the save key", () => {
  const { editor, reports } = attach({ value: "Note" });
  toEnd(editor);
  press(editor.view.dom, "Enter");
  press(editor.view.dom, "Enter", { ctrlKey: true });
  expect(reports.save).toHaveBeenCalledTimes(1);
  expect(reports.changed).toHaveBeenLastCalledWith("Note\n\n");
});

test("undo and redo take typing back and forth", () => {
  const { editor, reports } = attach({ value: "First\n\nSecond" });
  toEnd(editor);
  type(editor, " edited");
  press(editor.view.dom, "z", { ctrlKey: true });
  expect(reports.changed).toHaveBeenLastCalledWith("First\n\nSecond");
  press(editor.view.dom, "z", { ctrlKey: true, shiftKey: true });
  expect(reports.changed).toHaveBeenLastCalledWith("First\n\nSecond edited");
});

it.live("every formatting command shows an icon", () =>
  Effect.gen(function* () {
    const { editor } = attach();
    editor.commands.insertContent("/");
    yield* Effect.promise(() => settle());
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.length).toBeGreaterThan(10);
    expect(options.filter((option) => !option.querySelector("svg"))).toEqual(
      []
    );
  })
);
