import { afterAll, afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

/** Opens the note editor in a page of its own, and closes it after each test. */

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
}
export const { act, renderHtml, openPage } =
  await import("@/__tests__/helpers/page");
export const { MarkdownTextEditor } = await import("./EditorHost");
export const { preloadMarkdownTextEditor } = await import("../richEditorLater");

let root: Page | undefined;
/** Opens a page here, closed after the test. */
export const openHere = (...args: Parameters<typeof openPage>): Page => {
  root = openPage(...args);
  return root;
};
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => void root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

export const settle = () =>
  act(() => Effect.promise(() => window.happyDOM.waitUntilComplete()));
export const editorIn = (container: Element) =>
  container.querySelector<HTMLElement>(".note-editor");
/** What the browser asks for when someone types. */
export const typeIn = (editor: HTMLElement | null, data: string) => {
  editor?.focus();
  editor?.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      data,
      inputType: "insertText",
    })
  );
};

export const shown = (container: HTMLElement) => {
  if (container.querySelector("textarea")) {
    return "stand-in";
  }
  return editorIn(container) ? "editor" : "nothing";
};

export const renderEditor = (
  props: Partial<Parameters<typeof MarkdownTextEditor>[0]> = {}
) => {
  const container = document.body.appendChild(document.createElement("div"));
  openHere(container).show(
    MarkdownTextEditor({ onChange: () => undefined, value: "", ...props })
  );
  return container;
};
