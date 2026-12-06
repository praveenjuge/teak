import { describe, expect, test } from "bun:test";
import { shouldAllowClick } from "../../entrypoints/content/buttonStateMachine";

describe("inline button state machine", () => {
  test("prevents click while saving", () => {
    expect(shouldAllowClick("saving")).toBe(false);
  });

  test("prevents click after saved", () => {
    expect(shouldAllowClick("saved")).toBe(false);
  });

  test("allows click after error for retry", () => {
    expect(shouldAllowClick("error")).toBe(true);
  });
});
