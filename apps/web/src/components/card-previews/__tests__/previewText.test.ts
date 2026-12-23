import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/effect-test";
import { lexMarkdown } from "@teak/shared/markdownTokens";
import { Effect } from "effect";
import type { Page, Shown } from "@/__tests__/helpers/page";

const { requestFileTextPreview } = await import("../fileTextPreviewCache");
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
  requestFileTextPreview({
    cacheKey,
    fetchImpl: (() =>
      Promise.resolve(new Response(source))) as unknown as typeof fetch,
    fileUrl: `https://files.test/${cacheKey}`,
  });
await Effect.runPromise(
  Effect.andThen(seed("short", DOCUMENT), seed("long", LONG))
);

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const lexMarkdownInWorker = mock((source: string) =>
  Promise.resolve(structuredClone(lexMarkdown(source)))
);
const highlightCodeInWorker = mock(() =>
  Promise.resolve([{ type: "text" as const, value: "from the worker" }])
);
mock.module("@/lib/textPreviewWorker", () => ({
  highlightCodeInWorker,
  lexMarkdownInWorker,
}));
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { FileTextPreview, fileTextProps } = await import("../FileTextPreview");
const { SourceCode } = await import("../SourceCode");

let root: Page | undefined;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
      lexMarkdownInWorker.mockClear();
      highlightCodeInWorker.mockClear();
    })
  )
);

const mount = Effect.fnUntraced(function* (view: Shown) {
  const host = document.createElement("div");
  document.body.append(host);
  root = openPage(host, transport.client);
  const render = (next: Shown) => act(() => root?.show(next));
  yield* render(view);
  return { host, render };
});
const until = Effect.fnUntraced(function* (done: () => boolean) {
  for (let tries = 0; tries < 50 && !done(); tries++) {
    yield* act(() => Effect.sleep(5));
  }
});
const file = (cardId: string) =>
  draw(
    FileTextPreview,
    fileTextProps({
      cardId,
      fileUrl: `https://files.test/${cardId}`,
      format: { preview: "markdown" } as never,
    })
  );
const code = (text: string, language: string | null) =>
  draw(SourceCode, { code: text, language });

test("tokens sent from the worker render the same page", () => {
  const sent = structuredClone(lexMarkdown(DOCUMENT));
  expect(markupOf((h) => renderMarkdownTokens(h, sent))).toBe(
    markupOf((h) => renderMarkdown(h, DOCUMENT))
  );
});

describe("a Markdown file", () => {
  it.live("shows at once when it is short, lexed on the page", () =>
    Effect.gen(function* () {
      const { host } = yield* mount(file("short"));
      expect(host.querySelector("h1")?.textContent).toBe("Title");
      expect(lexMarkdownInWorker).not.toHaveBeenCalled();
    })
  );

  it.live("is lexed in the worker when it is long", () =>
    Effect.gen(function* () {
      const { host } = yield* mount(file("long"));
      yield* until(() => host.querySelector("h1") !== null);
      expect(lexMarkdownInWorker).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain("More text.");
    })
  );

  it.live("changes with the card", () =>
    Effect.gen(function* () {
      const { host, render } = yield* mount(file("short"));
      yield* render(file("long"));
      yield* until(() => host.textContent?.includes("More text.") === true);
      expect(host.textContent).toContain("More text.");
    })
  );
});

describe("source code", () => {
  it.live("is highlighted in the worker, even when short", () =>
    Effect.gen(function* () {
      const { host } = yield* mount(code("const a = 1;", "ts"));
      yield* until(() => host.textContent === "from the worker");
      expect(highlightCodeInWorker).toHaveBeenCalledWith(
        "typescript",
        "const a = 1;"
      );
      expect(host.textContent).toBe("from the worker");
    })
  );

  it.live("is highlighted on the page when the worker fails", () =>
    Effect.gen(function* () {
      highlightCodeInWorker.mockImplementationOnce(() =>
        Promise.reject(new Error("no worker"))
      );
      const { host } = yield* mount(code("let b = 2;", "js"));
      expect(host.textContent).toBe("let b = 2;");
      yield* until(() => host.querySelector("span") !== null);
      expect(host.querySelector("span")?.textContent).toBe("let");
      expect(host.textContent).toBe("let b = 2;");
    })
  );

  it.live("stays plain in other languages", () =>
    Effect.gen(function* () {
      const { host } = yield* mount(code("hello", null));
      expect(host.textContent).toBe("hello");
      expect(highlightCodeInWorker).not.toHaveBeenCalled();
    })
  );
});
