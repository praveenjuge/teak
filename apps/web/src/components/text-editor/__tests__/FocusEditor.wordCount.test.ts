import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { FocusEditorView } = await import("../FocusEditorView");

let root: Page | undefined;

afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
});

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

test("counts the note's words as Focus opens, before any typing", async () => {
  root = openPage(document.body.appendChild(document.createElement("div")));
  await render("# A heading\n\nfour more words here");
  expect(count()).toBe("6 words");
});

test("counts a note whose text arrives after Focus opened", async () => {
  root = openPage(document.body.appendChild(document.createElement("div")));
  await render("");
  expect(count()).toBe("0 words");
  await render("loaded after a reload");
  expect(count()).toBe("4 words");
});
