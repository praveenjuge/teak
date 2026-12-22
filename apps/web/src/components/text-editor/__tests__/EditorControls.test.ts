import { afterAll, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/effect-test";
import { Effect } from "effect";

GlobalRegistrator.register({ url: "http://localhost:3000" });
const { Editor } = await import("@tiptap/core");
const { documentExtensions, prepareMarkdownDocument } = await import(
  "../markdownDocument"
);
const { englishTranslator } = await import("@/lib/englishTranslators");
const { runInScope } = await import("@/lib/scoped");
const { editorFormatting } = await import("../EditorControls");
afterAll(() => GlobalRegistrator.unregister());
it.live(
  "format controls track marks, hold the original selection during a link edit and clean up on unmount",
  () =>
    Effect.gen(function* () {
      const container = document.body.appendChild(
        document.createElement("div")
      );
      const host = container.appendChild(document.createElement("div"));
      const editor = new Editor({
        element: host,
        extensions: documentExtensions(),
        content: prepareMarkdownDocument("First Second").document,
      });
      const close = runInScope(
        editorFormatting(editor, englishTranslator("textEditor"))
      );
      editor.commands.setTextSelection({ from: 1, to: 6 });
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      const bold = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Bold"]'
      );
      if (!bold) {
        throw new Error("Missing Bold");
      }
      expect(bold.getAttribute("aria-pressed")).toBe("false");
      bold.click();
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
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
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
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
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(field.getAttribute("aria-invalid")).toBe("true");
      editor.commands.setTextSelection({ from: 7, to: 13 });
      enter("https://example.com");
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(host.querySelector("a")?.textContent).toBe("First");
      expect(host.querySelector("a")?.getAttribute("href")).toBe(
        "https://example.com"
      );

      // Escape before the field has the focus still belongs to the link editor.
      const key = (init: KeyboardEventInit) => {
        const event = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        editor.view.dom.dispatchEvent(event);
        return event;
      };
      let reachedDialog = false;
      container.addEventListener("keydown", (event) => {
        reachedDialog ||= event.key === "Escape";
      });
      editor.commands.setTextSelection({ from: 7, to: 13 });
      key({ ctrlKey: true, key: "k" });
      expect(key({ key: "Escape" }).defaultPrevented).toBe(true);
      expect(reachedDialog).toBe(false);
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(host.querySelector("input")).toBeNull();
      key({ key: "Escape" });
      expect(reachedDialog).toBe(true);
      close();
      expect(host.querySelector("[role=toolbar]")).toBeNull();
      editor.destroy();
      container.remove();
    })
);
