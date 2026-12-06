import { expect, test } from "bun:test";
import { MAX_IMAGE_OCR_CHARS } from "@teak/files-protocol";
import { parseImageMetadata, parseImageText } from "./imageMetadata";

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
