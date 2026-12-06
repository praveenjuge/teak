import { describe, expect, test } from "bun:test";
import {
  CONTEXT_MENU_RELEASE_GRACE_MS,
  isMenuOpeningRelease,
} from "../contextMenuRelease";

describe("isMenuOpeningRelease", () => {
  test("a right-button release never picks an item", () => {
    expect(isMenuOpeningRelease({ button: 2, at: 5000 }, 0)).toBe(true);
    expect(isMenuOpeningRelease({ button: 2, at: 5000 }, null)).toBe(true);
  });

  test("any release right after the menu opens is the opening press", () => {
    expect(isMenuOpeningRelease({ button: 0, at: 1100 }, 1000)).toBe(true);
    expect(
      isMenuOpeningRelease(
        { button: 0, at: 1000 + CONTEXT_MENU_RELEASE_GRACE_MS },
        1000
      )
    ).toBe(false);
  });

  test("a left click after the grace period, or with no menu opened, counts", () => {
    expect(isMenuOpeningRelease({ button: 0, at: 5000 }, 1000)).toBe(false);
    expect(isMenuOpeningRelease({ button: 0, at: 5000 }, null)).toBe(false);
  });
});
