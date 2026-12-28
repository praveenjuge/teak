import { mock } from "bun:test";
import { Effect } from "effect";
import type { createAppTransport } from "@/__tests__/helpers/appTransport";
import { act, draw, openPage } from "@/__tests__/helpers/page";

/** Leaves the editor's plain textarea in place: the rich one loads later. */
export const keepPlainEditor = () =>
  mock.module("@/components/text-editor/richEditorLater", () => ({
    loadedRichEditor: () => null,
    preloadMarkdownTextEditor: Effect.void,
    richEditor: Effect.never,
  }));

type Transport = Awaited<ReturnType<typeof createAppTransport>>;

/** The new note's window on a page of its own, once its first reads are here. */
export const mountComposer = Effect.fnUntraced(function* (
  transport: Transport
) {
  const { NewNoteWindow } = yield* Effect.promise(
    () => import("@/components/note-window/NewNoteWindow")
  );
  const { openNewNote, runComposer } = yield* Effect.promise(
    () => import("../composerState")
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = openPage(container, transport.client);
  yield* act(() => {
    root.run(runComposer);
    root.show(draw(NewNoteWindow, {}));
    root.run(openNewNote);
  });
  yield* act(transport.settle);
  return root;
});

export const textarea = () => {
  const found = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Markdown content"]'
  );
  if (!found) {
    throw new Error("The new note's window isn't open");
  }
  return found;
};

export const type = (transport: Transport, text: string) =>
  act(() =>
    Effect.gen(function* () {
      const element = textarea();
      element.value = text;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      yield* transport.settle();
    })
  );

export const pressSave = (transport: Transport, times = 1) =>
  act(() =>
    Effect.gen(function* () {
      for (let press = 0; press < times; press += 1) {
        textarea().dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            key: "Enter",
          })
        );
      }
      yield* transport.settle();
    })
  );
