import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { lexMarkdown } from "@teak/shared/markdownTokens";

const { prefetchFileTextPreview } = await import("../fileTextPreviewCache");
const { OFF_THREAD_FROM } = await import("../previewText");
const { markupOf } = await import("./markup");
const { renderMarkdown, renderMarkdownTokens } = await import(
  "../MarkdownRenderer"
);

const DOCUMENT = [
  "# Title",
  "Text with a footnote[^1], **bold**, `code` and [a link](https://example.com).",
  "| a | b |\n|:-|-:|\n| 1 | 2 |",
  "- [x] done\n- [ ] todo",
  "```ts\nconst x = 1;\n```",
  "[^1]: The note &amp; more.",
].join("\n\n");
const LONG = `${DOCUMENT}\n\n${"More text. ".repeat(OFF_THREAD_FROM / 10)}`;

// Reads each file with Bun's own streams, before happy-dom replaces them.
const seed = (cacheKey: string, source: string) =>
  prefetchFileTextPreview({
    cacheKey,
    fetchImpl: (() =>
      Promise.resolve(new Response(source))) as unknown as typeof fetch,
    fileUrl: `https://files.test/${cacheKey}`,
  });
await seed("short", DOCUMENT);
await seed("long", LONG);

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const lexMarkdownInWorker = mock(async (source: string) =>
  structuredClone(lexMarkdown(source))
);
const highlightCodeInWorker = mock(async () => [
  { type: "text" as const, value: "from the worker" },
]);
mock.module("@/lib/textPreviewWorker", () => ({
  highlightCodeInWorker,
  lexMarkdownInWorker,
}));
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { FileTextPreview, fileTextProps } = await import("../FileTextPreview");
const { SourceCode } = await import("../SourceCode");

let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  lexMarkdownInWorker.mockClear();
  highlightCodeInWorker.mockClear();
});

const mount = async (view: React.ReactNode) => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const render = (next: React.ReactNode) =>
    act(() => root?.render(<transport.Provider>{next}</transport.Provider>));
  await render(view);
  return { host, render };
};
const until = async (done: () => boolean) => {
  for (let tries = 0; tries < 50 && !done(); tries++) {
    await act(() => Bun.sleep(5));
  }
};
const file = (cardId: string) => (
  <EffectView
    component={FileTextPreview}
    props={fileTextProps({
      cardId,
      fileUrl: `https://files.test/${cardId}`,
      format: { preview: "markdown" } as never,
    })}
  />
);
const code = (text: string, language: string | null) => (
  <EffectView component={SourceCode} props={{ code: text, language }} />
);

test("tokens sent from the worker render the same page", () => {
  const sent = structuredClone(lexMarkdown(DOCUMENT));
  expect(markupOf((h) => renderMarkdownTokens(h, sent))).toBe(
    markupOf((h) => renderMarkdown(h, DOCUMENT))
  );
});

describe("a Markdown file", () => {
  test("shows at once when it is short, lexed on the page", async () => {
    const { host } = await mount(file("short"));
    expect(host.querySelector("h1")?.textContent).toBe("Title");
    expect(lexMarkdownInWorker).not.toHaveBeenCalled();
  });

  test("is lexed in the worker when it is long", async () => {
    const { host } = await mount(file("long"));
    await until(() => host.querySelector("h1") !== null);
    expect(lexMarkdownInWorker).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("More text.");
  });

  test("changes with the card", async () => {
    const { host, render } = await mount(file("short"));
    await render(file("long"));
    await until(() => host.textContent?.includes("More text.") === true);
    expect(host.textContent).toContain("More text.");
  });
});

describe("source code", () => {
  test("is highlighted in the worker, even when short", async () => {
    const { host } = await mount(code("const a = 1;", "ts"));
    await until(() => host.textContent === "from the worker");
    expect(highlightCodeInWorker).toHaveBeenCalledWith(
      "typescript",
      "const a = 1;"
    );
    expect(host.textContent).toBe("from the worker");
  });

  test("is highlighted on the page when the worker fails", async () => {
    highlightCodeInWorker.mockImplementationOnce(() =>
      Promise.reject(new Error("no worker"))
    );
    const { host } = await mount(code("let b = 2;", "js"));
    expect(host.textContent).toBe("let b = 2;");
    await until(() => host.querySelector("span") !== null);
    expect(host.querySelector("span")?.textContent).toBe("let");
    expect(host.textContent).toBe("let b = 2;");
  });

  test("stays plain in other languages", async () => {
    const { host } = await mount(code("hello", null));
    expect(host.textContent).toBe("hello");
    expect(highlightCodeInWorker).not.toHaveBeenCalled();
  });
});
