import { describe, expect, test } from "bun:test";
import { refused } from "@/__tests__/helpers/v1Refusal";
import { englishTranslator } from "../englishTranslators";
import { getReprocessErrorMessage } from "../reprocessError";

const reprocessT = englishTranslator("lib.reprocess");
const errorsT = englishTranslator("errors");

describe("getReprocessErrorMessage", () => {
  test.each([
    ["RATE_LIMITED", "This card is already refreshing. Try again in a minute."],
    ["CONFLICT", "Restore this card from Trash before refreshing it"],
    ["NOT_FOUND", "Card not found"],
  ])("shows the backend's own %s message", (code, message) => {
    expect(
      getReprocessErrorMessage(refused({ code, message }), reprocessT, errorsT)
    ).toBe(message);
  });

  test.each([
    ["a network error", new Error("fetch failed")],
    [
      "an internal refusal",
      refused({ code: "INTERNAL", message: "stack trace" }),
    ],
    ["a blank message", refused({ code: "RATE_LIMITED", message: " " })],
    ["a string", "boom"],
    ["nothing", undefined],
  ])("falls back to a generic line for %s", (_label, error) => {
    expect(getReprocessErrorMessage(error, reprocessT, errorsT)).toBe(
      "Couldn't refresh this card. Try again in a moment."
    );
  });
});
