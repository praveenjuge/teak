import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
}
const { act, openPage, renderHtml } = await import("@/__tests__/helpers/page");
const { MarkdownTextEditor } = await import("./EditorHost");
const { preloadMarkdownTextEditor } = await import("../richEditorLater");

let root: Page | undefined;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const settle = () => act(() => window.happyDOM.waitUntilComplete());
const editorIn = (container: Element) =>
  container.querySelector<HTMLElement>(".note-editor");
/** What the browser asks for when someone types. */
const typeIn = (editor: HTMLElement | null, data: string) => {
  editor?.focus();
  editor?.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      data,
      inputType: "insertText",
    })
  );
};

const shown = (container: HTMLElement) => {
  if (container.querySelector("textarea")) {
    return "stand-in";
  }
  return editorIn(container) ? "editor" : "nothing";
};

const renderEditor = (
  props: Partial<Parameters<typeof MarkdownTextEditor>[0]> = {}
) => {
  const container = document.body.appendChild(document.createElement("div"));
  root = openPage(container);
  root?.show(
    MarkdownTextEditor({ onChange: () => undefined, value: "", ...props })
  );
  return container;
};

it.live(
  "the stand-in hands what was typed, and the caret, to the editor once its code arrives",
  () =>
    Effect.gen(function* () {
      const change = mock((_markdown: string) => undefined);
      const container = renderEditor({ onChange: change, value: "Draft" });
      expect(shown(container)).toBe("stand-in");
      container.querySelector("textarea")?.focus();
      yield* act(() => preloadMarkdownTextEditor);
      yield* settle();
      expect(shown(container)).toBe("editor");
      const editor = editorIn(container);
      expect(document.activeElement).toBe(editor);

      typeIn(editor, " more");
      expect(change).toHaveBeenCalledWith("Draft more");
    })
);

describe("the editor once its code is here", () => {
  it.live("an empty editor shows the stand-in first, then the editor", () =>
    Effect.gen(function* () {
      const container = renderEditor();
      expect(shown(container)).toBe("stand-in");
      yield* settle();
      expect(shown(container)).toBe("editor");
      expect(document.activeElement).toBe(document.body);
    })
  );

  test("an editor with a note in it opens as the editor at once", () => {
    expect(shown(renderEditor({ value: "A note" }))).toBe("editor");
  });

  it.live("the empty inline composer stays light until it receives focus", () =>
    Effect.gen(function* () {
      const container = renderEditor({ variant: "compact" });
      yield* settle();
      expect(shown(container)).toBe("stand-in");
      container.querySelector("textarea")?.focus();
      yield* settle();
      expect(shown(container)).toBe("editor");
      expect(document.activeElement).toBe(editorIn(container));
    })
  );
});

it.live(
  "an edit has reached the owner by the next key, so closing on it loses nothing",
  () =>
    Effect.gen(function* () {
      yield* preloadMarkdownTextEditor;
      let note = "Draft";
      const owner = () =>
        MarkdownTextEditor({
          onChange: (markdown) => {
            note = markdown;
            root?.show(owner());
          },
          value: note,
        });
      const container = document.body.appendChild(
        document.createElement("div")
      );
      root = openPage(container);
      root?.show(owner());
      typeIn(editorIn(container), "Last ");
      expect(note).toBe("Last Draft");
    })
);

it.live(
  "the editor goes and comes back with its page, preserving external updates without echoing them as edits",
  () =>
    Effect.gen(function* () {
      const container = document.body.appendChild(
        document.createElement("div")
      );
      const change = mock((_markdown: string) => undefined);
      const view = (value: string, disabled = false) =>
        MarkdownTextEditor({ disabled, onChange: change, value });
      const initial = view("First");
      const html = renderHtml(initial);
      expect(html).not.toContain("contenteditable");
      container.innerHTML = html;
      yield* act(() => {
        root = openPage(container, undefined, initial);
      });
      yield* settle();
      const first = editorIn(container);
      if (!first) {
        throw new Error("Missing mounted editor");
      }
      expect(first.textContent).toBe("First");
      yield* act(() => root?.show(view("Second", true)));
      expect(first.textContent).toBe("Second");
      expect(first.contentEditable).toBe("false");
      expect(editorIn(container)).toBe(first);
      yield* act(() => root?.show());
      expect(first.isConnected).toBe(false);
      yield* act(() => root?.show(view("Updated elsewhere")));
      yield* settle();
      const revealed = editorIn(container);
      if (!revealed) {
        throw new Error("Missing revealed editor");
      }
      expect(revealed).not.toBe(first);
      expect(revealed.textContent).toBe("Updated elsewhere");
      expect(container.querySelectorAll(".note-editor")).toHaveLength(1);
      expect(change).not.toHaveBeenCalled();
      yield* act(() => {
        typeIn(revealed, "New ");
      });
      expect(change).toHaveBeenCalledTimes(1);
      expect(change).toHaveBeenCalledWith("New Updated elsewhere");
      yield* act(() => root?.close());
      root = undefined;
      expect(revealed.isConnected).toBe(false);
    })
);
