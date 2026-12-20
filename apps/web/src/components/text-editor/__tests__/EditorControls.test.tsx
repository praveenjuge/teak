import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Editor } = await import("@tiptap/core");
const { documentExtensions, prepareMarkdownDocument } = await import(
  "../markdownDocument"
);
const { EditorFormatting } = await import("../EditorControls");
afterAll(() => GlobalRegistrator.unregister());
test("format controls track marks, hold the original selection during a link edit and clean up on unmount", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const host = container.appendChild(document.createElement("div"));
  const editor = new Editor({
    element: host,
    extensions: documentExtensions(),
    content: prepareMarkdownDocument("First Second").document,
  });
  const mount = container.appendChild(document.createElement("div"));
  const root = createRoot(mount);
  await act(() => root.render(<EditorFormatting editor={editor} />));
  editor.commands.setTextSelection({ from: 1, to: 6 });
  await window.happyDOM.waitUntilComplete();
  const bold = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Bold"]'
  );
  if (!bold) {
    throw new Error("Missing Bold");
  }
  expect(bold.getAttribute("aria-pressed")).toBe("false");
  bold.click();
  await window.happyDOM.waitUntilComplete();
  expect(editor.isActive("bold")).toBe(true);
  expect(bold.getAttribute("aria-pressed")).toBe("true");
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
  await window.happyDOM.waitUntilComplete();
  const field = host.querySelector("input");
  if (!field) {
    throw new Error("Missing URL input");
  }
  expect(document.activeElement).toBe(field);
  const enter = (url: string) => {
    field.value = url;
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    field.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      })
    );
  };
  enter("javascript:alert(1)");
  await window.happyDOM.waitUntilComplete();
  expect(field.getAttribute("aria-invalid")).toBe("true");
  editor.commands.setTextSelection({ from: 7, to: 13 });
  enter("https://example.com");
  await window.happyDOM.waitUntilComplete();
  expect(host.querySelector("a")?.textContent).toBe("First");
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "https://example.com"
  );
  await act(() => root.unmount());
  expect(host.querySelector("[role=toolbar]")).toBeNull();
  editor.destroy();
  container.remove();
});
