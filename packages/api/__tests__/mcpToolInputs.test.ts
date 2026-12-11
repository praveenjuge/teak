import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { runTeakV1Tool } from "../src/mcp/tools";

const neverCalled = () =>
  Effect.die(new Error("the public API must not be called for bad arguments"));

const errorText = async (name: string, input: unknown) => {
  const result = await Effect.runPromise(
    runTeakV1Tool(name, input, neverCalled)
  );
  expect(result.isError).toBe(true);
  return result.structuredContent?.error;
};

describe("card tool argument errors", () => {
  test("create_card with nothing to save names each argument once", async () => {
    expect(await errorText("teak_v1_create_card", {})).toBe(
      "Send `content`, `url` or `fileKey`"
    );
  });

  test("create_card with a file but no name or type says what's missing", async () => {
    expect(await errorText("teak_v1_create_card", { fileKey: "f/1" })).toBe(
      "`fileName` is required with `fileKey`; `mimeType` is required with `fileKey`"
    );
  });

  test("update_card with no change lists what it can change", async () => {
    expect(await errorText("teak_v1_update_card", { cardId: "card_1" })).toBe(
      "Send at least one of `content`, `url`, `notes`, `tags`, `metadataTitle`, `removeAiTags`, `addColors`, `removeColors`"
    );
  });
});
