import { describe, expect, mock, test } from "bun:test";
import { prepareMarkdown } from "@teak/shared/text/preparedMarkdown";
import type { PreparedText } from "@teak/shared/text/preparedText";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { renderHtml, draw } = await import("@/__tests__/helpers/page");
const { FileTextPreview } = await import("../FileTextPreview");
const { fileTextProps, requestPreparedText } =
  await import("../preparedTextCache");
const { seedText } = await import("./seedText");

const markupOf = Effect.fnUntraced(function* (
  cardId: string,
  text: PreparedText
) {
  yield* seedText(cardId, text);
  const props = fileTextProps({
    cardId,
    fileUrl: "https://files.test/file",
    format: { preview: text.kind === "markdown" ? "markdown" : "source" },
  });
  return props
    ? renderHtml(draw(FileTextPreview, props), transport.client).replace(
        / data-effect-state="[^"]*"/gu,
        ""
      )
    : "";
});

describe("file text previews", () => {
  it.live("draws code in the server's colours, as inert text", () =>
    Effect.gen(function* () {
      const markup = yield* markupOf("code", {
        code: "let a = <b>;",
        colors: [3, 2, 9, 0],
        kind: "code",
      });
      expect(markup).toContain('<span class="code-keyword">let</span>');
      expect(markup).toContain(" a = &lt;b&gt;;");
    })
  );

  it.live("draws plain text without colours", () =>
    Effect.gen(function* () {
      const markup = yield* markupOf("plain", {
        code: "<script>alert(1)</script>\n",
        colors: null,
        kind: "code",
      });
      expect(markup).not.toContain("<span");
      expect(markup).toContain("&lt;script&gt;alert(1)&lt;/script&gt;\n");
    })
  );

  it.live("draws Markdown with its code blocks coloured", () =>
    Effect.gen(function* () {
      const markup = yield* markupOf(
        "markdown",
        prepareMarkdown(
          "# Safe\n<script>alert(1)</script>\n[bad](javascript:alert(1))\n\n```ts\nlet a\n```\n\n```\nraw\n```",
          () => [3, 2, 3, 0]
        )
      );
      expect(markup).toContain("Safe");
      expect(markup).not.toContain("<script>");
      expect(markup).not.toContain("javascript:");
      expect(markup).toContain('<span class="code-keyword">let</span>');
      expect(markup).toContain('<pre tabindex="0"><code>raw\n</code></pre>');
    })
  );

  test("shows only text files as text", () => {
    const of = (format: Parameters<typeof fileTextProps>[0]["format"]) =>
      fileTextProps({ fileUrl: "https://files.test/a", format })?.view;
    expect(of({ language: "tsx", preview: "source" })).toEqual({
      grammar: "typescript",
      kind: "code",
    });
    expect(of({ language: "__proto__", preview: "source" })).toEqual({
      grammar: null,
      kind: "code",
    });
    expect(of({ preview: "pdf" })).toBeUndefined();
    expect(of(null)).toBeUndefined();
  });
});

describe("requestPreparedText", () => {
  const request = (cacheKey: string, fetchImpl: () => Promise<Response>) =>
    requestPreparedText({
      cacheKey,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      fileUrl: "https://files.test/users/u/a%20b.md?exp=1&sig=2",
      view: { kind: "markdown" },
    });

  it.live("asks for the prepared version once, with the file's signature", () =>
    Effect.gen(function* () {
      const answer = mock((_url?: string) =>
        Promise.resolve(Response.json(prepareMarkdown("Hi")))
      );
      const [first, second] = yield* Effect.all(
        [request("once", answer), request("once", answer)],
        { concurrency: 2 }
      );
      expect(first).toBe(second);
      expect(yield* request("once", answer)).toBe(first);
      expect(answer).toHaveBeenCalledTimes(1);
      expect(answer.mock.calls[0]?.[0]).toBe(
        "https://files.test/__prepared/v1/markdown/users/u/a%20b.md?exp=1&sig=2"
      );
    })
  );

  it.live("is null for a text the server can't show, and asks again", () =>
    Effect.gen(function* () {
      const refuse = () => Promise.resolve(new Response(null, { status: 413 }));
      expect(yield* request("large", refuse)).toBeNull();
      expect(
        yield* request("large", () =>
          Promise.resolve(Response.json(prepareMarkdown("Hi")))
        )
      ).not.toBeNull();
    })
  );
});
