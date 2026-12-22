import { describe, expect, test } from "bun:test";
import { it } from "@teak/effect-test";
import { Effect } from "effect";
import type { Shown } from "@/__tests__/helpers/page";

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const renderMarkup = (node: Shown) =>
  renderHtml(node, transport.client).replace(
    / data-effect-state="[^"]*"/gu,
    ""
  );
const renderSource = (code: string, language?: string) =>
  renderMarkup(draw(SourceCode, { code, language: language ?? null }));
const renderMarkdownFile = Effect.fnUntraced(function* (source: string) {
  const fileUrl = `https://files.test/${encodeURIComponent(source)}`;
  yield* requestFileTextPreview({
    cacheKey: fileUrl,
    fetchImpl: (() =>
      Promise.resolve(new Response(source))) as unknown as typeof fetch,
    fileUrl,
  });
  return renderMarkup(
    draw(
      FileTextPreview,
      fileTextProps({
        fileUrl,
        format: { preview: "markdown" } as never,
      })
    )
  );
});

const { renderHtml, draw } = await import("@/__tests__/helpers/page");
const { FileTextPreview, fileTextProps } = await import("../FileTextPreview");
const { SourceCode } = await import("../SourceCode");
const { loadFileTextPreview, requestFileTextPreview } = await import(
  "../fileTextPreviewCache"
);
const { grammarFor } = await import("../codeGrammars");
const { highlightCode } = await import("../highlightCode");

describe("file text previews", () => {
  test.each([
    ["javascript", "const value = 1;"],
    ["js", "const value = 1;"],
    ["jsx", "const element = <Button />;"],
    ["typescript", "const value: number = 1;"],
    ["ts", "const value: number = 1;"],
    ["tsx", "const element: Node = <Button />;"],
    ["html", "<strong>Text</strong>"],
    ["markup", "<strong>Text</strong>"],
    ["mdx", "<Component />"],
    ["css", "body { color: red; }"],
    ["json", '{"value": 1}'],
    ["markdown", "# Heading"],
  ])("highlights the supported %s language", (language, code) => {
    const grammar = grammarFor(language);
    expect(grammar).toBeString();
    const nodes = highlightCode(grammar as string, code);
    expect(nodes.some((node) => node.type === "element")).toBe(true);
  });

  test("the server renders code plain; colours come after hydration", () => {
    const markup = renderSource("const element = <Button />;", "tsx");

    expect(markup).not.toContain("<span");
    expect(markup).not.toContain("<Button");
    expect(markup).toContain("const element = &lt;Button /&gt;;");
  });

  test.each([
    undefined,
    "text",
    "plain",
    "unknown-language",
    "__proto__",
    "constructor",
    "toString",
  ])("renders %s source as inert plain text", (language) => {
    const markup = renderSource("<script>alert(1)</script>\n", language);

    expect(markup).not.toContain("<script>");
    expect(markup).toContain("&lt;script&gt;alert(1)&lt;/script&gt;\n");
  });

  test("escapes source code instead of executing markup", () => {
    const markup = renderSource(
      'const value = "<script>alert(1)</script>";',
      "tsx"
    );

    expect(markup).not.toContain("<script>");
    expect(markup).toContain("&lt;");
  });

  it.live("sanitizes Markdown HTML and unsafe links", () =>
    Effect.gen(function* () {
      const markup = yield* renderMarkdownFile(
        "# Safe\n<script>alert(1)</script>\n[bad](javascript:alert(1))"
      );

      expect(markup).toContain("Safe");
      expect(markup).not.toContain("<script>");
      expect(markup).not.toContain('href="javascript:');
    })
  );

  it.live("renders MDX as inert Markdown without a source disclosure", () =>
    Effect.gen(function* () {
      const markup = yield* renderMarkdownFile(
        'import Widget from "./Widget"\n\n<Widget />'
      );

      expect(markup).not.toContain("<summary");
      expect(markup).not.toContain("<Widget");
      expect(markup).toContain("Widget");
    })
  );

  it.live(
    "cancels unknown-length previews before buffering past the limit",
    () =>
      Effect.gen(function* () {
        let cancelled = false;
        const fetchImpl = () =>
          Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                cancel() {
                  cancelled = true;
                },
                start(controller) {
                  controller.enqueue(new Uint8Array([65, 66, 67]));
                  controller.enqueue(new Uint8Array([68, 69, 70]));
                },
              })
            )
          );

        expect(
          yield* loadFileTextPreview("https://files.example/source", {
            fetchImpl: fetchImpl as typeof fetch,
            maxBytes: 5,
          })
        ).toBeNull();
        // The stream hears it a moment after the answer.
        yield* Effect.sleep(1);
        expect(cancelled).toBe(true);
      })
  );
});
