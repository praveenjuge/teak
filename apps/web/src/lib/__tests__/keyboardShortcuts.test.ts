import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  ariaKeyShortcut,
  isOverlayOpen,
  platformKey,
} from "../keyboardShortcuts";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

describe("platformKey", () => {
  test.each([
    ["Mod", "⌘", "Ctrl"],
    ["Shift", "⇧", "Shift"],
    ["Enter", "↩", "Enter"],
    ["Alt", "⌥", "Alt"],
    ["Delete", "⌫", "Delete"],
    ["B", "B", "B"],
  ])("labels %p as %p on a Mac and %p elsewhere", (key, mac, other) => {
    expect(platformKey(key, true)).toBe(mac);
    expect(platformKey(key, false)).toBe(other);
  });
});

describe("ariaKeyShortcut", () => {
  test("names Mod as Meta on a Mac and Control elsewhere", () => {
    expect(ariaKeyShortcut(["Mod", "Shift", "S"], true)).toBe("Meta+Shift+S");
    expect(ariaKeyShortcut(["Mod", "Enter"], false)).toBe("Control+Enter");
  });

  test("uses the key names aria-keyshortcuts expects", () => {
    expect(ariaKeyShortcut(["Esc"])).toBe("Escape");
    expect(ariaKeyShortcut(["←"])).toBe("ArrowLeft");
    expect(ariaKeyShortcut(["F"])).toBe("F");
  });

  test("names Delete as Backspace on a Mac, the key the card menu answers", () => {
    expect(ariaKeyShortcut(["Delete"], true)).toBe("Backspace");
    expect(ariaKeyShortcut(["Delete"], false)).toBe("Delete");
  });
});

describe("isOverlayOpen", () => {
  afterEach(() => document.body.replaceChildren());
  const open = (layout: "panel" | "sheet") => {
    document.body.innerHTML = `
      <button id="tile">Tile</button>
      <div role="dialog" data-open data-card-layout="${layout}"><button id="inside">In</button></div>`;
  };
  const focus = (id: string) => document.getElementById(id)?.focus();

  test("a card beside the library leaves the page its keys until it has the focus", () => {
    open("panel");
    focus("tile");
    expect(isOverlayOpen()).toBe(false);
    focus("inside");
    expect(isOverlayOpen()).toBe(true);
  });

  test("a card in a phone's sheet always takes the keys", () => {
    open("sheet");
    focus("tile");
    expect(isOverlayOpen()).toBe(true);
  });
});
