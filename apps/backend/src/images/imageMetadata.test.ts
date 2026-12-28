import { describe, expect, mock, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { provideAi } from "../ai/aiEffect";
import type { CoreEnv } from "../index";
import { OpFailure } from "../ops/opFailure";
import { MAX_IMAGE_OCR_CHARS } from "../protocol";
import { failed, failureText } from "../test/effects";
import { imageText, parseImageMetadata, parseImageText } from "./imageMetadata";

test.each([
  [
    "a fenced object, dropping unknown keys and trimming the summary",
    '```json\n{"tags":["red","square"],"summary":"  A red square. ","mood":"calm"}\n```',
    { summary: "A red square.", tags: ["red", "square"] },
  ],
  ["no tags", '{"tags":[],"summary":"A red square."}', null],
  ["text that is not JSON", "A red square.", null],
  [
    "text that is only noise",
    '{"tags":["red"],"summary":"A red square.","text":" — · "}',
    { summary: "A red square.", tags: ["red"], text: "" },
  ],
  [
    "text read from a receipt, tidied",
    '{"tags":["receipt"],"summary":"A receipt.","text":"Invoice   4411\\r\\nTotal due: $12  "}',
    {
      summary: "A receipt.",
      tags: ["receipt"],
      text: "Invoice 4411\nTotal due: $12",
    },
  ],
  [
    "a region form of a language",
    '{"tags":["菜单"],"summary":"一份菜单。","text":"今日菜单","language":"zh-CN"}',
    { language: "zh", summary: "一份菜单。", tags: ["菜单"], text: "今日菜单" },
  ],
  ["text that is a number", '{"tags":["red"],"summary":"A.","text":42}', null],
])("image metadata from %s", (_name, raw, expected) => {
  expect(parseImageMetadata(raw)).toEqual(expected);
});

test("text longer than the cap is cut, not rejected", () => {
  const text = "word ".repeat(1000);
  const parsed = parseImageMetadata(
    JSON.stringify({ summary: "A wall of text.", tags: ["text"], text })
  );
  expect(parsed?.text).toHaveLength(MAX_IMAGE_OCR_CHARS - 1);
  expect(parsed?.text?.startsWith("word word")).toBe(true);
});

test.each([
  [
    "a receipt, tidied",
    '{"text":"Total   due\\r\\n$12  "}',
    { text: "Total due\n$12" },
  ],
  ["noise", '{"text":" — · "}', { text: "" }],
  ["text that is a number", '{"text":42}', null],
  ["not JSON", "Exit", null],
])("image text from %s", (_name, raw, expected) => {
  expect(parseImageText(raw)).toEqual(expected);
});

describe("readImageText failures", () => {
  const DATA_URL = "data:image/jpeg;base64,AA==";
  const envWith = (...replies: unknown[]) => {
    const run = mock();
    for (const reply of replies) {
      if (reply instanceof Error) {
        run.mockRejectedValueOnce(reply);
      } else {
        run.mockResolvedValueOnce(reply);
      }
    }
    return { env: { AI: { run } } as unknown as CoreEnv, run };
  };

  it.live("tries again after a malformed answer", () =>
    Effect.gen(function* () {
      const { env, run } = envWith(
        { nope: true },
        '{"text":"Open daily 9 to 5"}'
      );
      expect(
        yield* imageText(DATA_URL, "teak.ai.ocr.image").pipe(provideAi(env))
      ).toBe("Open daily 9 to 5");
      expect(run).toHaveBeenCalledTimes(2);
    })
  );

  it.live("answers INVALID_INPUT when every answer fails to parse", () =>
    Effect.gen(function* () {
      const { env, run } = envWith("no json", "no json", "no json");
      const error = yield* failed(
        imageText(DATA_URL, "f").pipe(provideAi(env))
      );
      expect(error).toBeInstanceOf(OpFailure);
      expect((error as OpFailure).answer.code).toBe("INVALID_INPUT");
      expect(run).toHaveBeenCalledTimes(3);
    })
  );

  it.live(
    "throws malformed_workers_ai_response once every answer is malformed",
    () =>
      Effect.gen(function* () {
        const { env, run } = envWith({}, {}, {});
        expect(
          yield* failureText(imageText(DATA_URL, "f").pipe(provideAi(env)))
        ).toContain("malformed_workers_ai_response");
        expect(run).toHaveBeenCalledTimes(3);
      })
  );

  it.live("fails AI_CAPACITY at once when Workers AI is busy", () =>
    Effect.gen(function* () {
      const { env, run } = envWith(
        Object.assign(new Error("busy"), { code: 3040 })
      );
      const error = yield* failed(
        imageText(DATA_URL, "f").pipe(provideAi(env))
      );
      expect((error as OpFailure).answer.code).toBe("AI_CAPACITY");
      expect(run).toHaveBeenCalledTimes(1);
    })
  );
});
