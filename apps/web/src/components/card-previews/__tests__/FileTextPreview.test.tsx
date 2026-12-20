import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const renderMarkup = (node: ReactNode) =>
  renderToStaticMarkup(<transport.Provider>{node}</transport.Provider>);

const { SafeMarkdownPreview, SourceCodePreview } = await import(
  "../FileTextPreview"
);
const { loadFileTextPreview } = await import("../fileTextPreviewCache");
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
    const markup = renderMarkup(
      <SourceCodePreview code="const element = <Button />;" language="tsx" />
    );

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
    const markup = renderMarkup(
      <SourceCodePreview
        code={"<script>alert(1)</script>\n"}
        language={language}
      />
    );

    expect(markup).not.toContain("<script>");
    expect(markup).toContain("&lt;script&gt;alert(1)&lt;/script&gt;\n");
  });

  test("escapes source code instead of executing markup", () => {
    const markup = renderMarkup(
      <SourceCodePreview
        code={'const value = "<script>alert(1)</script>";'}
        language="tsx"
      />
    );

    expect(markup).not.toContain("<script>");
    expect(markup).toContain("&lt;");
  });

  test("sanitizes Markdown HTML and unsafe links", () => {
    const markup = renderMarkup(
      <SafeMarkdownPreview
        source={"# Safe\n<script>alert(1)</script>\n[bad](javascript:alert(1))"}
      />
    );

    expect(markup).toContain("Safe");
    expect(markup).not.toContain("<script>");
    expect(markup).not.toContain('href="javascript:');
  });

  test("renders MDX as inert Markdown without a source disclosure", () => {
    const markup = renderMarkup(
      <SafeMarkdownPreview
        source={'import Widget from "./Widget"\n\n<Widget />'}
      />
    );

    expect(markup).not.toContain("<summary");
    expect(markup).not.toContain("<Widget");
    expect(markup).toContain("Widget");
  });

  test("cancels unknown-length previews before buffering past the limit", async () => {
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

    await expect(
      loadFileTextPreview("https://files.example/source", {
        fetchImpl: fetchImpl as typeof fetch,
        maxBytes: 5,
      })
    ).resolves.toBeNull();
    expect(cancelled).toBe(true);
  });
});
