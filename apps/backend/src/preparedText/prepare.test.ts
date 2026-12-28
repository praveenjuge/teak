import { test } from "bun:test";
import {
  colorRuns,
  type PreparedText,
  parsePreparedTextPath,
} from "@teak/shared/text/preparedText";
import { describe, expect, it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import fixture from "../../../../packages/shared/__tests__/fixtures/preparedText.json";
import { prepareText } from "./prepare";

const codeOf = (prepared: PreparedText) =>
  prepared.kind === "code" ? colorRuns(prepared.code, prepared.colors) : [];

describe("prepareText", () => {
  test.each([
    ["css", "body { color: red; }"],
    ["javascript", "const element = <Button />;"],
    ["json", '{"value": 1}'],
    ["markdown", "# Heading\n\n> quote"],
    ["typescript", "const value: number = 1;"],
    ["xml", "<strong>Text</strong>"],
  ] as const)("colours %s and keeps its text", (grammar, code) =>
    runTest(
      Effect.gen(function* () {
        const runs = codeOf(
          yield* prepareText(code, { grammar, kind: "code" })
        );
        expect(runs.map((run) => run.text).join("")).toBe(code);
        expect(runs.some((run) => run.color !== "plain")).toBe(true);
      })
    )
  );

  it.live("names what each piece of code is", () =>
    Effect.gen(function* () {
      const runs = codeOf(
        yield* prepareText('class A {} // "b" 😀\nconst n = 1;', {
          grammar: "typescript",
          kind: "code",
        })
      );
      expect(runs.filter((run) => run.color !== "plain")).toEqual([
        { color: "keyword", text: "class" },
        { color: "type", text: "A" },
        { color: "comment", text: '// "b" 😀' },
        { color: "keyword", text: "const" },
        { color: "number", text: "1" },
      ]);
    })
  );

  it.live("leaves text with no grammar plain", () =>
    Effect.gen(function* () {
      expect(
        yield* prepareText("<b>hi</b>", { grammar: null, kind: "code" })
      ).toEqual({ code: "<b>hi</b>", colors: null, kind: "code" });
    })
  );

  it.live("colours a Markdown file's code blocks, not an article's", () =>
    Effect.gen(function* () {
      const source = "```ts\nlet a\n```\n\n```\nraw\n```";
      const file = yield* prepareText(source, { kind: "markdown" });
      const article = yield* prepareText(source, { kind: "article" });
      expect(file).toMatchObject({
        nodes: [
          { code: "let a\n", language: "ts", tag: "pre" },
          "\n",
          { code: "raw\n", colors: null, language: null, tag: "pre" },
        ],
      });
      expect(file.kind === "markdown" && file.nodes[0]).toHaveProperty(
        "colors",
        [3, 2, 3, 0]
      );
      expect(article.kind === "markdown" && article.nodes[0]).toHaveProperty(
        "colors",
        null
      );
    })
  );
});

// The rows the Apple and Android apps draw from (`fixtures/preparedText.json`).
describe("the native apps' prepared texts", () => {
  test.each(fixture.markdown)("Markdown: $name", ({ markdown, prepared }) =>
    runTest(
      Effect.gen(function* () {
        const live: unknown = yield* prepareText(markdown, {
          kind: "markdown",
        });
        expect(live).toEqual(prepared);
      })
    )
  );

  test.each(fixture.code)("code in $language", ({ code, language, prepared }) =>
    runTest(
      Effect.gen(function* () {
        const parsed = parsePreparedTextPath(
          `/__prepared/v1/code-${language ?? "plain"}/users/a/file`
        );
        const live: unknown = yield* prepareText(
          code,
          parsed?.view ?? { kind: "article" }
        );
        expect(live).toEqual(prepared);
      })
    )
  );

  test.each([
    ["code-tsx", { grammar: "typescript", kind: "code" }],
    ["code-markup", { grammar: "xml", kind: "code" }],
    ["code-xml", { grammar: "xml", kind: "code" }],
    ["code-csv", { grammar: null, kind: "code" }],
    ["code-constructor", { grammar: null, kind: "code" }],
    ["markdown", { kind: "markdown" }],
    ["code-", null],
    ["code-a1", null],
    ["other", null],
  ] as const)("reads the view %s", (segment, view) => {
    expect(
      parsePreparedTextPath(`/__prepared/v1/${segment}/users/a/file`)?.view ??
        null
    ).toEqual(view);
  });
});
