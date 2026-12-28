import { afterEach, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { NoteEditor } from "../note/noteEditor";
import type { RichEditor, RichEditorOptions } from "../richEditor";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { englishTranslator } = await import("@/lib/englishTranslators");
const { runInScope } = await import("@/lib/scoped");
const { attachRichEditor } = await import("../richEditor");
const { endOf } = await import("../note/edits");
const { blocksText } = await import("../note/fragments");
const { leavesOf, textOf } = await import("../note/note");

/** The rich editor on a page of its own, closed after each test. */

export const t = englishTranslator("textEditor");
let close: (() => void) | undefined;
/** Called by each test file: a hook here would run only for the first one. */
export const closeAfterEach = () =>
  afterEach(() => {
    close?.();
    close = undefined;
    document.body.innerHTML = "";
  });

export const attach = (options: Partial<RichEditorOptions> = {}) => {
  const element = document.body.appendChild(document.createElement("div"));
  const reports = {
    changed: mock((_markdown: string) => undefined),
    fullScreen: mock(() => false),
    limitExceeded: mock(() => undefined),
    openCard: mock((_id: string) => undefined),
    pasteFiles: mock((_files: File[]) => false),
    save: mock(() => true),
  };
  const all = { t, value: "", ...options };
  let attached: RichEditor | undefined;
  const closeThis = runInScope(
    attachRichEditor(element, all, reports).pipe(
      Effect.tap((made) =>
        Effect.sync(() => {
          attached = made;
        })
      )
    )
  );
  close = closeThis;
  if (!attached) {
    throw new Error("The editor didn't attach at once");
  }
  return { ...attached, close: closeThis, element, options: all, reports };
};

/** The note's text, a line for each block. */
export const textIn = (editor: NoteEditor) => blocksText(editor.state().blocks);
/** Types one character after another, so rules such as `> ` run. */
export const type = (editor: NoteEditor, value: string) => {
  for (const character of value) {
    editor.type(character);
  }
};
const pointAt = (editor: NoteEditor, marked: string) => {
  const [before, after] = marked.split("|");
  const leaf = leavesOf(editor.state().blocks).find(({ inline }) =>
    textOf(inline).includes(before + after)
  );
  if (!leaf) {
    throw new Error(`Nothing reads ${marked}`);
  }
  const start = textOf(leaf.inline).indexOf(before + after);
  return { leaf: leaf.id, offset: start + before.length };
};
/** Puts the caret at the `|` of `from`, or selects from it to that of `to`. */
export const caretAt = (editor: NoteEditor, from: string, to = from) =>
  editor.select(pointAt(editor, from), pointAt(editor, to));
export const caretToEnd = (editor: NoteEditor) => {
  const last = leavesOf(editor.state().blocks).at(-1);
  if (last) {
    editor.select(endOf(last));
  }
};
export const paste = ({ dom }: NoteEditor, value: string, html = "") => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", value);
  clipboardData.setData("text/html", html);
  dom.dispatchEvent(
    new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData,
    })
  );
};
/** A key and what the browser asks for with it, as Enter's line. */
export const enter = ({ dom }: NoteEditor) =>
  dom.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertParagraph",
    })
  );

export const settle = () => window.happyDOM.waitUntilComplete();
export const press = (
  dom: HTMLElement,
  key: string,
  more: KeyboardEventInit = {}
) =>
  dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      ...more,
    })
  );
