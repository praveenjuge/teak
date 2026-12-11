import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { decodeRuntimeRequest } from "../../lib/runtimeRequest";
import { MESSAGE_TYPES } from "../../types/messages";

const accepts = (message: unknown) =>
  Option.isSome(decodeRuntimeRequest(message));

describe("the background's messages", () => {
  test("accepts every request the popup and pages send", () => {
    for (const message of [
      { type: MESSAGE_TYPES.GET_AUTH_STATE },
      { type: MESSAGE_TYPES.RETRY_PENDING },
      { type: MESSAGE_TYPES.SAVE_FILE, payload: { id: "save_1" } },
      {
        type: MESSAGE_TYPES.SAVE_FILE,
        payload: { id: "save_1", file: new File(["x"], "x.txt") },
      },
      {
        type: MESSAGE_TYPES.SAVE_CONTENT,
        payload: {
          content: "https://a.test",
          source: "popup-auto-save",
          tabId: 3,
        },
      },
      {
        type: MESSAGE_TYPES.SAVE_ASSET,
        payload: { assetUrl: "https://a.test/a.png" },
      },
      {
        type: MESSAGE_TYPES.SAVE_POST,
        payload: {
          permalink: "https://x.com/a/status/1",
          platform: "x",
          postKey: "1",
        },
      },
      {
        type: MESSAGE_TYPES.PATCH_CARD,
        payload: { cardId: "card_1", tags: ["Design"], addedTags: ["design"] },
      },
      {
        type: MESSAGE_TYPES.LOAD_SAVE_DETAILS,
        payload: { cardId: "card_1", alreadySaved: false },
      },
    ]) {
      expect(accepts(message)).toBe(true);
    }
  });

  test("turns away anything else", () => {
    for (const message of [
      null,
      "TEAK_SIGN_IN",
      { type: "TEAK_UNKNOWN" },
      { type: MESSAGE_TYPES.SAVE_FILE, payload: { id: "" } },
      {
        type: MESSAGE_TYPES.SAVE_FILE,
        payload: { id: "a", file: "not a file" },
      },
      {
        type: MESSAGE_TYPES.SAVE_CONTENT,
        payload: { content: "x", source: "shortcut" },
      },
      {
        type: MESSAGE_TYPES.SAVE_CONTENT,
        payload: { content: "x", source: "context-menu", tabId: -1 },
      },
      {
        type: MESSAGE_TYPES.SAVE_CONTENT,
        payload: {
          content: "x".repeat(512 * 1024 + 1),
          source: "context-menu",
        },
      },
      {
        type: MESSAGE_TYPES.SAVE_ASSET,
        payload: { assetUrl: "x".repeat(8193) },
      },
      {
        type: MESSAGE_TYPES.PATCH_CARD,
        payload: { cardId: "card 1", tags: [] },
      },
      { type: MESSAGE_TYPES.PATCH_CARD, payload: { cardId: "card_1" } },
      {
        type: MESSAGE_TYPES.PATCH_CARD,
        payload: { cardId: "card_1", tags: ["a"], addedTags: ["b"] },
      },
      { type: MESSAGE_TYPES.LOAD_SAVE_DETAILS, payload: { cardId: "card_1" } },
    ]) {
      expect(accepts(message)).toBe(false);
    }
  });
});
