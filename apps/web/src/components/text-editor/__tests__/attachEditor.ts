import { afterEach, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { RichEditor, RichEditorOptions } from "../richEditor";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { englishTranslator } = await import("@/lib/englishTranslators");
const { runInScope } = await import("@/lib/scoped");
const { attachRichEditor } = await import("../richEditor");

/** The rich editor on a page of its own, closed after each test. */

export const t = englishTranslator("textEditor");
let close: (() => void) | undefined;
/** Called by each test file: a hook here would run only for the first one. */
export const closeAfterEach = () =>
  afterEach(() => {
    close?.();
    close = undefined;
    document.body.innerHTML = "";
  });

export const attach = (options: Partial<RichEditorOptions> = {}) => {
  const element = document.body.appendChild(document.createElement("div"));
  const reports = {
    changed: mock((_markdown: string) => undefined),
    fullScreen: mock(() => false),
    limitExceeded: mock(() => undefined),
    openCard: mock((_id: string) => undefined),
    pasteFiles: mock((_files: File[]) => false),
    save: mock(() => true),
  };
  const all = { t, value: "", ...options };
  let attached: RichEditor | undefined;
  close = runInScope(
    attachRichEditor(element, all, reports).pipe(
      Effect.tap((made) =>
        Effect.sync(() => {
          attached = made;
        })
      )
    )
  );
  if (!attached) {
    throw new Error("The editor didn't attach at once");
  }
  return { ...attached, element, options: all, reports };
};

export const settle = () => window.happyDOM.waitUntilComplete();
export const press = (
  dom: HTMLElement,
  key: string,
  more: KeyboardEventInit = {}
) =>
  dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      ...more,
    })
  );
