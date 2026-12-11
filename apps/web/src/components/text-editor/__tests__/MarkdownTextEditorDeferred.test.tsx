import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

mock.module("../LoadedMarkdownTextEditor", () => ({
  default: ({ value }: { value: string }) => (
    <div data-rich-editor="">{value}</div>
  ),
}));
const { act } = await import("react");
const { flushSync } = await import("react-dom");
const { createRoot } = await import("react-dom/client");
const { MarkdownTextEditor, preloadMarkdownTextEditor } = await import(
  "../MarkdownTextEditor"
);
// The editor's code is already here, as on any page after the first.
await preloadMarkdownTextEditor();

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

/** What the page shows in the click that opens it, then once it settles. */
function renderEditor(value: string, variant?: "compact") {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  let first = "";
  act(() => {
    flushSync(() =>
      root?.render(
        <MarkdownTextEditor
          onChange={() => undefined}
          value={value}
          variant={variant}
        />
      )
    );
    first = shown(container);
  });
  return {
    first,
    settled: shown(container),
    focus: () => {
      act(() => container.querySelector("textarea")?.focus());
      return shown(container);
    },
  };
}

const shown = (container: HTMLElement) => {
  if (container.querySelector("[data-rich-editor]")) {
    return "editor";
  }
  return container.querySelector("textarea") ? "stand-in" : "nothing";
};

describe("the editor once its code is here", () => {
  test("an empty editor shows the stand-in first, then the editor", () => {
    expect(renderEditor("")).toMatchObject({
      first: "stand-in",
      settled: "editor",
    });
  });

  test("an editor with a note in it opens as the editor at once", () => {
    expect(renderEditor("A note")).toMatchObject({
      first: "editor",
      settled: "editor",
    });
  });

  test("the empty inline composer stays light until it receives focus", () => {
    const composer = renderEditor("", "compact");
    expect(composer.settled).toBe("stand-in");
    expect(composer.focus()).toBe("editor");
  });
});
