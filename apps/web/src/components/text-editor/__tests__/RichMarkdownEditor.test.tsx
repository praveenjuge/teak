import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Editor } from "@tiptap/core";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act, Activity } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { RichMarkdownEditor } = await import("../RichMarkdownEditor");

afterAll(() => GlobalRegistrator.unregister());

test("the editor follows its Activity, preserving external updates without echoing them as edits", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const editors: Editor[] = [];
  const onReady = (editor: Editor) => {
    editors.push(editor);
  };
  const change = mock((_markdown: string) => undefined);
  const view = (
    value: string,
    mode: "visible" | "hidden" = "visible",
    disabled = false
  ) => (
    <Activity mode={mode}>
      <RichMarkdownEditor
        disabled={disabled}
        onChange={change}
        onEditorReady={onReady}
        value={value}
      />
    </Activity>
  );
  const initial = view("First");
  const html = renderToString(initial);
  expect(html).not.toContain("contenteditable");
  container.innerHTML = html;
  let root: Root | undefined;
  try {
    await act(() => {
      root = hydrateRoot(container, initial);
    });
    const first = editors.at(-1);
    if (!first) {
      throw new Error("Missing mounted editor");
    }
    expect(first.getText()).toBe("First");
    await act(() => root?.render(view("Second", "visible", true)));
    expect(first.getText()).toBe("Second");
    expect(first.isEditable).toBe(false);
    expect(editors).toHaveLength(1);
    await act(() => root?.render(view("Second", "hidden")));
    expect(first.isDestroyed).toBe(true);
    await act(() => root?.render(view("Updated elsewhere", "hidden")));
    await act(() => root?.render(view("Updated elsewhere")));
    const revealed = editors.at(-1);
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
  } finally {
    await act(() => root?.unmount());
    container.remove();
  }
  expect(editors.every((editor) => editor.isDestroyed)).toBe(true);
});
