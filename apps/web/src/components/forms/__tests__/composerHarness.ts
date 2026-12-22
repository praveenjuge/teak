import { mock } from "bun:test";
import { Effect } from "effect";
import type { createAppTransport } from "@/__tests__/helpers/appTransport";
import type { Page } from "@/__tests__/helpers/page";
import { act, draw, openPage } from "@/__tests__/helpers/page";

/** Leaves the editor's plain textarea in place: happy-dom can't run Tiptap. */
export const keepPlainEditor = () =>
  mock.module("@/components/text-editor/richEditorLater", () => ({
    loadedRichEditor: () => null,
    preloadMarkdownTextEditor: () => Promise.resolve(),
    richEditor: Effect.never,
  }));

type Transport = Awaited<ReturnType<typeof createAppTransport>>;

/** The composer on a page of its own, once its first reads are here. */
export async function mountComposer(transport: Transport): Promise<Page> {
  const { Composer } = await import("../Composer");
  const { runComposer } = await import("../composerState");
  const container = document.createElement("div");
  document.body.append(container);
  const root = openPage(container, transport.client);
  await act(() => {
    root.run(runComposer);
    root.show(
      draw(Composer, { autoFocus: false, onOpenCard: () => undefined })
    );
  });
  await act(transport.settle);
  return root;
}

export const textarea = () => {
  const found = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Markdown content"]'
  );
  if (!found) {
    throw new Error("The composer isn't on the page");
  }
  return found;
};

export const type = (transport: Transport, text: string) =>
  act(async () => {
    const element = textarea();
    element.value = text;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    await transport.settle();
  });

export const pressSave = (transport: Transport, times = 1) =>
  act(async () => {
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
    await transport.settle();
  });
