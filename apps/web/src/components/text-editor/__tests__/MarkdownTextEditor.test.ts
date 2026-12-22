import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Editor } from "@tiptap/core";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
}
const { act, openPage, renderHtml } = await import("@/__tests__/helpers/page");
const { MarkdownTextEditor } = await import("./EditorHost");
const { preloadMarkdownTextEditor } = await import("../richEditorLater");

let root: Page | undefined;
afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
});
afterAll(() => GlobalRegistrator.unregister());

const settle = () => act(() => window.happyDOM.waitUntilComplete());
/** Tiptap leaves the editor on the element it edits. */
const editorIn = (container: Element) =>
  (container.querySelector(".ProseMirror") as { editor?: Editor } | null)
    ?.editor;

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
  act(() =>
    root?.show(
      MarkdownTextEditor({ onChange: () => undefined, value: "", ...props })
    )
  );
  return container;
};

test("the stand-in hands what was typed, and the caret, to the editor once its code arrives", async () => {
  const change = mock((_markdown: string) => undefined);
  const container = renderEditor({ onChange: change, value: "Draft" });
  expect(shown(container)).toBe("stand-in");
  act(() => container.querySelector("textarea")?.focus());
  await act(() => preloadMarkdownTextEditor());
  await settle();
  expect(shown(container)).toBe("editor");
  const editor = editorIn(container);
  expect(document.activeElement).toBe(editor?.view.dom ?? null);
  act(() => {
    editor?.commands.insertContent(" more");
  });
  expect(change).toHaveBeenCalledWith("Draft more");
});

describe("the editor once its code is here", () => {
  test("an empty editor shows the stand-in first, then the editor", async () => {
    const container = renderEditor();
    expect(shown(container)).toBe("stand-in");
    await settle();
    expect(shown(container)).toBe("editor");
    expect(document.activeElement).toBe(document.body);
  });

  test("an editor with a note in it opens as the editor at once", () => {
    expect(shown(renderEditor({ value: "A note" }))).toBe("editor");
  });

  test("the empty inline composer stays light until it receives focus", async () => {
    const container = renderEditor({ variant: "compact" });
    await settle();
    expect(shown(container)).toBe("stand-in");
    act(() => container.querySelector("textarea")?.focus());
    await settle();
    expect(shown(container)).toBe("editor");
    expect(document.activeElement).toBe(editorIn(container)?.view.dom ?? null);
  });
});

test("an edit has reached the owner by the next key, so closing on it loses nothing", async () => {
  await preloadMarkdownTextEditor();
  let note = "Draft";
  const owner = () =>
    MarkdownTextEditor({
      onChange: (markdown) => {
        note = markdown;
        root?.show(owner());
      },
      value: note,
    });
  const container = document.body.appendChild(document.createElement("div"));
  root = openPage(container);
  act(() => root?.show(owner()));
  editorIn(container)?.commands.insertContent("Last ");
  expect(note).toBe("Last Draft");
});

test("the editor goes and comes back with its page, preserving external updates without echoing them as edits", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const change = mock((_markdown: string) => undefined);
  const view = (value: string, disabled = false) =>
    MarkdownTextEditor({ disabled, onChange: change, value });
  const initial = view("First");
  const html = renderHtml(initial);
  expect(html).not.toContain("contenteditable");
  container.innerHTML = html;
  await act(() => {
    root = openPage(container, undefined, initial);
  });
  await settle();
  const first = editorIn(container);
  if (!first) {
    throw new Error("Missing mounted editor");
  }
  expect(first.getText()).toBe("First");
  await act(() => root?.show(view("Second", true)));
  expect(first.getText()).toBe("Second");
  expect(first.isEditable).toBe(false);
  expect(editorIn(container)).toBe(first);
  await act(() => root?.show());
  expect(first.isDestroyed).toBe(true);
  await act(() => root?.show(view("Updated elsewhere")));
  await settle();
  const revealed = editorIn(container);
  if (!revealed) {
    throw new Error("Missing revealed editor");
  }
  expect(revealed).not.toBe(first);
  expect(revealed.getText()).toBe("Updated elsewhere");
  expect(container.querySelectorAll(".ProseMirror")).toHaveLength(1);
  expect(change).not.toHaveBeenCalled();
  await act(() => {
    revealed.commands.insertContent("New ");
  });
  expect(change).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledWith("New Updated elsewhere");
  await act(() => root?.close());
  root = undefined;
  expect(revealed.isDestroyed).toBe(true);
});
