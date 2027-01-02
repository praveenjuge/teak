import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { appActionKey } from "../appCommands";
import { EARLY_SHORTCUTS } from "../earlyShortcuts";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

/** Answers false when the script took the key. */
const press = (
  key: string,
  init: KeyboardEventInit = {},
  target: HTMLElement = document.body
) =>
  target.dispatchEvent(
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
  const box = holder.querySelector<HTMLElement>("textarea, input, button");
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
  delete document.documentElement.dataset.earlyNote;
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

test("search selects what it holds, as the app's own key does", () => {
  const search = drawn(
    "data-library-search",
    '<input value="old words">'
  ) as HTMLInputElement;
  press("/");
  expect([search.selectionStart, search.selectionEnd]).toEqual([0, 9]);
});

test("N presses the first card once the app has drawn it as a button", () => {
  const card = drawn("data-new-note-composer", "<button></button>");
  let presses = 0;
  card.addEventListener("click", () => {
    presses += 1;
  });
  expect(press("n")).toBe(false);
  expect(presses).toBe(1);
});

test.each([
  ["Ctrl", { ctrlKey: true }],
  ["Meta", { metaKey: true }],
  ["Alt", { altKey: true }],
  ["Shift", { key: "N", shiftKey: true }],
  ["a held key", { repeat: true }],
  ["an input method", { isComposing: true }],
])("leaves %s alone", (_name, init) => {
  const note = drawn("data-new-note-composer", "<textarea></textarea>");
  expect(press("n", init)).toBe(true);
  expect(document.activeElement).not.toBe(note);
});

test("leaves keys typed in a field alone", () => {
  drawn("data-new-note-composer", "<textarea></textarea>");
  const search = drawn("data-library-search", "<input>");
  search.focus();
  expect(press("n", {}, search)).toBe(true);
  expect(document.activeElement).toBe(search);
});

test("leaves every key alone once the app listens", () => {
  const note = drawn("data-new-note-composer", "<textarea></textarea>");
  document.documentElement.dataset.shortcutsReady = "";
  expect(press("n")).toBe(true);
  expect(document.activeElement).not.toBe(note);
});

const earlyNote = () => document.documentElement.dataset.earlyNote;

test("a page without a note box keeps what follows N for the app", () => {
  expect(press("n")).toBe(false);
  expect(earlyNote()).toBe("");
  for (const key of ["E", "g", "g", "x", "Backspace", "Enter", "/", "n"]) {
    expect(press(key)).toBe(false);
  }
  // A held key writes once, and a browser shortcut stays the browser's.
  expect(press("n", { repeat: true })).toBe(false);
  expect(press("r", { ctrlKey: true })).toBe(true);
  expect(press("Shift")).toBe(true);
  // Option and a letter write a character on a Mac.
  expect(press("é", { altKey: true })).toBe(false);
  expect(earlyNote()).toBe("Egg\n/né");
});

test("Escape, or typing somewhere else, lets the early note go", () => {
  press("n");
  press("a");
  press("Escape");
  expect(earlyNote()).toBeUndefined();
  press("n");
  const search = drawn("data-library-search", "<input>");
  expect(press("b", {}, search)).toBe(true);
  expect(earlyNote()).toBeUndefined();
});

test("other keys on a page without a note box are left alone", () => {
  expect(press("e")).toBe(true);
  expect(earlyNote()).toBeUndefined();
});

test("a page that never goes live gets its keys back, and keeps the text", () => {
  const start = Date.now();
  setSystemTime(start);
  press("n");
  press("a");
  setSystemTime(start + 15_001);
  expect(press("b")).toBe(true);
  expect(earlyNote()).toBe("a");
  press("Escape");
  expect(earlyNote()).toBeUndefined();
  setSystemTime();
});
