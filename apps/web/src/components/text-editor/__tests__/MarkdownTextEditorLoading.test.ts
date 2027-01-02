import { expect, mock } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

const {
  act,
  editorIn,
  preloadMarkdownTextEditor,
  renderEditor,
  settle,
  shown,
  typeIn,
} = await import("./textEditorPage");

// In a file of its own: another test would have loaded the editor.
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
