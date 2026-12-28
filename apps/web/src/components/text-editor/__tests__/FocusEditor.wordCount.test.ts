import { afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { FocusEditorView } = await import("../FocusEditorView");

let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);

const render = (value: string) =>
  act(() =>
    root?.show(
      draw(FocusEditorView, {
        canSave: true,
        cardLinks: undefined,
        disabled: false,
        open: true,
        placeholder: "Write",
        saveLabel: undefined,
        title: "Focus",
        value,
      })
    )
  );

const count = () =>
  document.querySelector("output[data-word-count]")?.textContent;

it.live("counts the note's words as Focus opens, before any typing", () =>
  Effect.gen(function* () {
    root = openPage(document.body.appendChild(document.createElement("div")));
    yield* render("# A heading\n\nfour more words here");
    expect(count()).toBe("6 words");
  })
);

it.live("counts a note whose text arrives after Focus opened", () =>
  Effect.gen(function* () {
    root = openPage(document.body.appendChild(document.createElement("div")));
    yield* render("");
    expect(count()).toBe("0 words");
    yield* render("loaded after a reload");
    expect(count()).toBe("4 words");
  })
);
