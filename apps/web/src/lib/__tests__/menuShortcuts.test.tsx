import { describe, expect, test } from "bun:test";
import { matchesMenuShortcut } from "../menuShortcuts";

describe("matchesMenuShortcut", () => {
  const key = (value: string, modifiers: Partial<KeyboardEvent> = {}) => ({
    altKey: false,
    ctrlKey: false,
    key: value,
    metaKey: false,
    shiftKey: false,
    ...modifiers,
  });

  test.each([
    ["F", key("f"), true],
    ["F", key("F"), true],
    ["F", key("t"), false],
    ["F", key("f", { metaKey: true }), false],
    ["Control+C", key("c", { ctrlKey: true }), true],
    ["Control+C", key("c"), false],
    ["Control+C", key("c", { metaKey: true }), false],
    ["Meta+C", key("c", { metaKey: true }), true],
    ["Delete", key("Delete"), true],
    ["Delete", key("Backspace"), true],
    ["Backspace", key("Delete"), true],
    ["Delete", key("d"), false],
  ] as const)("matches %p against %o: %p", (keys, event, expected) => {
    expect(matchesMenuShortcut(keys, event)).toBe(expected);
  });
});
