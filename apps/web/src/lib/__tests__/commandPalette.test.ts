import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const {
  isCommandPaletteKey,
  paletteCardHref,
  paletteSearchAllHref,
  paletteShuffleHref,
  parseSettingsDialogParam,
  shouldOpenPalette,
} = await import("../commandPalette");

afterEach(() => {
  document.body.replaceChildren();
});

type Modifiers = Partial<{
  altKey: boolean;
  ctrlKey: boolean;
  defaultPrevented: boolean;
  isComposing: boolean;
  metaKey: boolean;
  repeat: boolean;
  shiftKey: boolean;
}>;

const keyEvent = (
  target: EventTarget | null,
  modifiers: Modifiers,
  key = "k"
) => ({
  altKey: false,
  ctrlKey: false,
  defaultPrevented: false,
  key,
  metaKey: false,
  shiftKey: false,
  target,
  ...modifiers,
});

const mount = (html: string): HTMLElement => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.body.replaceChildren(...parsed.body.childNodes);
  return document.querySelector("[data-target]") ?? document.body;
};

describe("isCommandPaletteKey", () => {
  test.each([
    ["Cmd+K on a Mac", true, { metaKey: true }, "k", true],
    [
      "Cmd+Shift+K on a Mac",
      true,
      { metaKey: true, shiftKey: true },
      "K",
      false,
    ],
    ["Ctrl+K on a Mac", true, { ctrlKey: true }, "k", false],
    ["Cmd+Alt+K on a Mac", true, { metaKey: true, altKey: true }, "k", false],
    ["Ctrl+K elsewhere", false, { ctrlKey: true }, "k", true],
    ["Ctrl+K with Caps Lock elsewhere", false, { ctrlKey: true }, "K", true],
    ["Meta+K elsewhere", false, { metaKey: true }, "k", false],
    [
      "Ctrl+Shift+K elsewhere",
      false,
      { ctrlKey: true, shiftKey: true },
      "K",
      false,
    ],
    ["a plain K", false, {}, "k", false],
    ["Ctrl+J", false, { ctrlKey: true }, "j", false],
  ] as const)("%s", (_name, apple, modifiers, key, expected) => {
    expect(
      isCommandPaletteKey(keyEvent(document.body, modifiers, key), apple)
    ).toBe(expected);
  });
});

describe("shouldOpenPalette", () => {
  test.each([
    ["the page", "<main data-target></main>", {}, true],
    ["the search box", "<input data-target />", {}, true],
    ["a textarea", "<textarea data-target></textarea>", {}, true],
    [
      "a text editor",
      "<div contenteditable='true'><p data-target>note</p></div>",
      {},
      false,
    ],
    [
      "a read-only editor",
      "<div contenteditable='false'><p data-target>note</p></div>",
      {},
      true,
    ],
    [
      "an event the editor took",
      "<main data-target></main>",
      { defaultPrevented: true },
      false,
    ],
    ["a key held down", "<main data-target></main>", { repeat: true }, false],
    [
      "an IME composition",
      "<input data-target />",
      { isComposing: true },
      false,
    ],
    [
      "an open menu",
      "<main data-target></main><div role='menu' data-open></div>",
      {},
      false,
    ],
    [
      "an open dialog, such as the card modal",
      "<div role='dialog' data-open><button data-target></button></div>",
      {},
      false,
    ],
    [
      "a closed dialog",
      "<main data-target></main><div role='dialog' data-closed></div>",
      {},
      true,
    ],
    [
      "the shortcuts list",
      "<div role='dialog' data-open data-keyboard-shortcuts-dialog><button data-target></button></div>",
      {},
      true,
    ],
  ] as const)("from %s", (_name, html, modifiers, expected) => {
    const target = mount(html);
    expect(
      shouldOpenPalette(
        keyEvent(target, { ctrlKey: true, ...modifiers }),
        document,
        false
      )
    ).toBe(expected);
  });

  test("not for Shift+Cmd+K", () => {
    const target = mount("<main data-target></main>");
    expect(
      shouldOpenPalette(
        keyEvent(target, { metaKey: true, shiftKey: true }, "K"),
        document,
        true
      )
    ).toBe(false);
  });
});

describe("paletteCardHref", () => {
  test.each([
    ["Everything", "/", "", "/?card=c1"],
    [
      "Everything with a search",
      "/",
      "?q=bauhaus&sort=oldest",
      "/?q=bauhaus&sort=oldest&card=c1",
    ],
    ["Archive", "/archive", "", "/archive?card=c1"],
    [
      "a folder",
      "/f/folder1",
      "?type=link%2Cimage",
      "/f/folder1?type=link%2Cimage&card=c1",
    ],
    ["a card already open", "/favorites", "?card=c0", "/favorites?card=c1"],
    ["Settings", "/settings", "?dialog=export", "/?card=c1"],
    ["Tags", "/tags", "", "/?card=c1"],
    ["no page", null, "", "/?card=c1"],
  ] as const)("from %s", (_name, pathname, search, expected) => {
    expect(paletteCardHref("c1", pathname, search)).toBe(expected);
  });
});

describe("paletteShuffleHref", () => {
  test.each([
    ["Everything", "/", "", "/?sort=shuffle"],
    [
      "a search, dropping the old seed and card",
      "/",
      "?q=red&sort=shuffle&seed=4&card=c1",
      "/?q=red&sort=shuffle",
    ],
    ["a folder", "/f/folder1", "?sort=oldest", "/f/folder1?sort=shuffle"],
    ["Settings", "/settings", "", "/?sort=shuffle"],
  ] as const)("from %s", (_name, pathname, search, expected) => {
    expect(paletteShuffleHref(pathname, search)).toBe(expected);
  });
});

test.each([
  ["/", "/?q=%23design+site%3Aa.com"],
  ["/favorites", "/?q=%23design+site%3Aa.com"],
  ["/settings", "/?q=%23design+site%3Aa.com"],
  [null, "/?q=%23design+site%3Aa.com"],
  ["/archive", "/archive?q=%23design+site%3Aa.com"],
] as const)("Search all from %p opens %p", (pathname, expected) => {
  expect(paletteSearchAllHref("  #design site:a.com ", pathname)).toBe(
    expected
  );
});

test.each([
  ["import", "import"],
  ["export", "export"],
  ["Export", null],
  ["delete-account", null],
  ["", null],
  [null, null],
] as const)("the Settings dialog param %p opens %p", (value, expected) => {
  expect(parseSettingsDialogParam(value)).toBe(expected);
});
