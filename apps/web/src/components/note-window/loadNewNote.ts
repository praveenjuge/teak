import { Effect } from "effect";
import * as Component from "effect/ui/Component";
import { loadPart } from "@/lib/loadPart";
import { preloadMarkdownTextEditor } from "../text-editor/richEditorLater";

/** The new note's window, whose code loads apart from the page. */
export const NewNoteWindow = Component.lazy("NewNoteWindow", () =>
  loadPart(
    () => import("./NewNoteWindow"),
    (module) => module.NewNoteWindow
  )
);

/**
 * Loads the window and its editor ahead, so a note can still be written after
 * the connection drops.
 */
export const preloadNewNote = Effect.ignore(
  Effect.all(
    [
      preloadMarkdownTextEditor,
      Effect.tryPromise(() => NewNoteWindow.preload()),
    ],
    { concurrency: "unbounded" }
  )
);
