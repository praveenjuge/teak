import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

mock.module("../richEditorLater", () => ({
  loadedRichEditor: () => null,
  richEditor: Effect.never,
}));
const { act, openPage } = await import("@/__tests__/helpers/page");
const { MarkdownTextEditor } = await import("./EditorHost");
const { markdownTools } = await import("@/lib/markdownLater");

let root: Page | undefined;

afterEach(() => {
  act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
});

function renderEditor(
  props: Partial<Parameters<typeof MarkdownTextEditor>[0]> = {}
) {
  const onChange = mock((_content: string) => undefined);
  const container = document.createElement("div");
  container.setAttribute("data-new-note-composer", "");
  document.body.append(container);
  root = openPage(container);
  act(() =>
    root?.show(
      MarkdownTextEditor({
        ariaLabel: "Markdown content",
        onChange,
        value: "Draft",
        ...props,
      })
    )
  );
  const textarea = container.querySelector("textarea");
  if (!textarea) {
    throw new Error("No stand-in textarea");
  }
  return { onChange, textarea };
}

function type(textarea: HTMLTextAreaElement, text: string) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value"
  )?.set;
  act(() => {
    setValue?.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(textarea: HTMLTextAreaElement, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    textarea.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("the editor while it loads", () => {
  test("edits the same Markdown in a plain textarea", () => {
    const { onChange, textarea } = renderEditor();
    expect(textarea.value).toBe("Draft");
    expect(textarea.getAttribute("aria-label")).toBe("Markdown content");
    type(textarea, "Draft and more");
    expect(onChange).toHaveBeenCalledWith("Draft and more");
  });

  test("saves typed HTML as text, as the rich editor does", async () => {
    // The stand-in escapes as the editor does once the Markdown tools,
    // which it fetches on focus, have arrived.
    await Effect.runPromise(markdownTools);
    const saved: string[] = [];
    const composer = (value: string) =>
      MarkdownTextEditor({
        onChange: (content) => {
          saved.push(content);
          root?.show(composer(content));
        },
        value,
      });
    const container = document.createElement("div");
    document.body.append(container);
    root = openPage(container);
    act(() => root?.show(composer("")));
    const textarea = container.querySelector("textarea");
    if (!textarea) {
      throw new Error("No stand-in textarea");
    }
    const note = [
      'Hi <script>alert("x")</script> in `<b>`',
      "",
      "    <div>",
      "",
      "- <i>item</i>",
      "- ```",
      "  <pre>",
      "  ```",
    ].join("\n");
    type(textarea, note);
    expect(saved.at(-1)).toBe(
      [
        'Hi &lt;script&gt;alert("x")&lt;/script&gt; in `<b>`',
        "",
        "    <div>",
        "",
        "- &lt;i&gt;item&lt;/i&gt;",
        "- ```",
        "  <pre>",
        "  ```",
      ].join("\n")
    );
    expect(textarea.value).toBe(note);
  });

  test("leaves the HTML a note already holds as it is", () => {
    const { onChange, textarea } = renderEditor({ value: "<b>Draft</b>" });
    type(textarea, "<b>Draft</b> <i>more</i>");
    expect(onChange).toHaveBeenCalledWith("<b>Draft</b> <i>more</i>");
  });

  test("refuses a note over 512 KiB", () => {
    const onLimitExceeded = mock(() => undefined);
    const { onChange, textarea } = renderEditor({ onLimitExceeded });
    type(textarea, "x".repeat(512 * 1024 + 1));
    expect(onLimitExceeded).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("saves and opens full screen from the keyboard", () => {
    const onSaveShortcut = mock(() => undefined);
    const onOpenFullScreen = mock(() => undefined);
    const { textarea } = renderEditor({ onOpenFullScreen, onSaveShortcut });
    expect(press(textarea, { ctrlKey: true, key: "Enter" })).toBe(true);
    expect(onSaveShortcut).toHaveBeenCalledTimes(1);
    expect(press(textarea, { ctrlKey: true, key: "e" })).toBe(true);
    expect(onOpenFullScreen).toHaveBeenCalledTimes(1);
    expect(press(textarea, { key: "Enter" })).toBe(false);
  });

  test("Escape leaves the field only where the owner asks for it", async () => {
    const { textarea } = renderEditor({ blurOnEscape: true });
    act(() => textarea.focus());
    expect(press(textarea, { key: "Escape" })).toBe(true);
    await act(() => window.happyDOM.waitUntilComplete());
    expect(document.activeElement).not.toBe(textarea);
    const { textarea: plain } = renderEditor();
    expect(press(plain, { key: "Escape" })).toBe(false);
  });

  test("a late answer to an edit keeps what was typed since", async () => {
    const answer = (value: string) =>
      root?.show(MarkdownTextEditor({ onChange: () => undefined, value }));
    const container = document.body.appendChild(document.createElement("div"));
    root = openPage(container);
    act(() => answer(""));
    const textarea = container.querySelector("textarea");
    if (!textarea) {
      throw new Error("No stand-in textarea");
    }
    type(textarea, "a");
    type(textarea, "ab");
    await act(() => answer("a"));
    expect(textarea.value).toBe("ab");
    await act(() => answer("ab"));
    await act(() => answer(""));
    expect(textarea.value).toBe("");
  });
});
