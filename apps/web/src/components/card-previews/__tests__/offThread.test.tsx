import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { lexMarkdown } from "@teak/shared/markdownTokens";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const lexMarkdownInWorker = mock(async (source: string) =>
  structuredClone(lexMarkdown(source))
);
const highlightCodeInWorker = mock(async () => []);
mock.module("@/lib/textPreviewWorker", () => ({
  highlightCodeInWorker,
  lexMarkdownInWorker,
}));
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { renderMarkdown, renderMarkdownTokens } = await import(
  "../MarkdownRenderer"
);
const { OFF_THREAD_FROM, useMarkdownTokens } = await import("../offThread");

const DOCUMENT = [
  "# Title",
  "Text with a footnote[^1], **bold**, `code` and [a link](https://example.com).",
  "| a | b |\n|:-|-:|\n| 1 | 2 |",
  "- [x] done\n- [ ] todo",
  "```ts\nconst x = 1;\n```",
  "[^1]: The note &amp; more.",
].join("\n\n");

describe("Markdown prepared in the worker", () => {
  test("tokens sent from the worker render the same page", () => {
    // The worker's answer arrives as a structured clone of its tokens.
    const sent = structuredClone(lexMarkdown(DOCUMENT));
    expect(renderToStaticMarkup(<div>{renderMarkdownTokens(sent)}</div>)).toBe(
      renderToStaticMarkup(<div>{renderMarkdown(DOCUMENT)}</div>)
    );
  });
});

let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  lexMarkdownInWorker.mockClear();
});

const Probe = ({ source }: { source: string }) => {
  const tokens = useMarkdownTokens(source);
  return <p>{tokens ? `tokens ${tokens.length}` : "lexing"}</p>;
};

const mount = (source: string) => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(<Probe source={source} />));
  return host;
};

describe("useMarkdownTokens", () => {
  test("lexes short Markdown at once, on the page", () => {
    const host = mount(DOCUMENT);
    expect(host.textContent).toStartWith("tokens");
    expect(lexMarkdownInWorker).not.toHaveBeenCalled();
  });

  test("lexes long Markdown in the worker", async () => {
    const long = `${DOCUMENT}\n\n${"More text. ".repeat(OFF_THREAD_FROM / 10)}`;
    const host = mount(long);
    expect(host.textContent).toBe("lexing");
    await act(async () => {
      await Bun.sleep(0);
    });
    expect(lexMarkdownInWorker).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe(`tokens ${lexMarkdown(long).length}`);
  });
});
