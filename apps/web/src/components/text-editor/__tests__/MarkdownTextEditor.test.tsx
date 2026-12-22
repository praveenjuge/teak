import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Editor } from "@tiptap/core";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act, Activity, useState } = await import("react");
const { createRoot, hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { MarkdownTextEditor } = await import("../MarkdownTextEditor");
const { preloadMarkdownTextEditor } = await import("../richEditorLater");

let root: Root | undefined;
afterEach(async () => {
  await act(() => root?.unmount());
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
  root = createRoot(container);
  act(() =>
    root?.render(
      <MarkdownTextEditor onChange={() => undefined} value="" {...props} />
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
  function Owner() {
    const [note, setNote] = useState("Draft");
    return (
      <>
        <output>{note}</output>
        <MarkdownTextEditor onChange={setNote} value={note} />
      </>
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root?.render(<Owner />));
  // As in the browser, where nothing waits for React after a key.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  try {
    editorIn(container)?.commands.insertContent("Last ");
    expect(container.querySelector("output")?.textContent).toBe("Last Draft");
  } finally {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  }
});

test("the editor follows its Activity, preserving external updates without echoing them as edits", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const change = mock((_markdown: string) => undefined);
  const view = (
    value: string,
    mode: "visible" | "hidden" = "visible",
    disabled = false
  ) => (
    <Activity mode={mode}>
      <MarkdownTextEditor disabled={disabled} onChange={change} value={value} />
    </Activity>
  );
  const initial = view("First");
  const html = renderToString(initial);
  expect(html).not.toContain("contenteditable");
  container.innerHTML = html;
  await act(() => {
    root = hydrateRoot(container, initial);
  });
  await settle();
  const first = editorIn(container);
  if (!first) {
    throw new Error("Missing mounted editor");
  }
  expect(first.getText()).toBe("First");
  await act(() => root?.render(view("Second", "visible", true)));
  expect(first.getText()).toBe("Second");
  expect(first.isEditable).toBe(false);
  expect(editorIn(container)).toBe(first);
  await act(() => root?.render(view("Second", "hidden")));
  expect(first.isDestroyed).toBe(true);
  await act(() => root?.render(view("Updated elsewhere", "hidden")));
  await act(() => root?.render(view("Updated elsewhere")));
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
  await act(() => root?.unmount());
  root = undefined;
  expect(revealed.isDestroyed).toBe(true);
});
