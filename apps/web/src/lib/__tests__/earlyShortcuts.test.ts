import { afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { appActionKey } from "../appCommands";
import { EARLY_SHORTCUTS } from "../earlyShortcuts";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const press = (key: string, init: KeyboardEventInit = {}) =>
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      ...init,
    })
  );

const drawn = (attribute: string, html: string) => {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const box = holder.querySelector<HTMLElement>("textarea, input");
  if (!box) {
    throw new Error("nothing drawn");
  }
  (attribute === "data-library-search" ? box : holder).setAttribute(
    attribute,
    ""
  );
  // happy-dom lays nothing out, so nothing would count as shown.
  box.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
  document.body.append(holder);
  return box;
};

beforeEach(() => {
  delete document.documentElement.dataset.shortcutsReady;
  // Runs as the page's inline script does.
  new Function(EARLY_SHORTCUTS)();
});

afterEach(() => {
  // The script takes itself off at the first key once the app listens.
  document.documentElement.dataset.shortcutsReady = "";
  press("x");
  delete document.documentElement.dataset.shortcutsReady;
  document.body.replaceChildren();
});

test("the app's own keys for a new note and for search work early", () => {
  const note = drawn("data-new-note-composer", "<textarea></textarea>");
  const search = drawn("data-library-search", "<input>");
  expect(press(appActionKey("newNote"))).toBe(false);
  expect(document.activeElement).toBe(note);
  note.blur();
  expect(press(appActionKey("search"))).toBe(false);
  expect(document.activeElement).toBe(search);
});

test("keys with Ctrl, and any key once the app listens, are left alone", () => {
  const note = drawn("data-new-note-composer", "<textarea></textarea>");
  expect(press("n", { ctrlKey: true })).toBe(true);
  document.documentElement.dataset.shortcutsReady = "";
  expect(press("n")).toBe(true);
  expect(document.activeElement).not.toBe(note);
});
