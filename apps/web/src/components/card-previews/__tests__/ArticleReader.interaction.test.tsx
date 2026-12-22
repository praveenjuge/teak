import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Read with Bun's own streams, before happy-dom replaces them.
const { prefetchFileTextPreview } = await import("../fileTextPreviewCache");
await prefetchFileTextPreview({
  cacheKey: "post",
  fetchImpl: (() =>
    Promise.resolve(new Response("The post."))) as unknown as typeof fetch,
  fileUrl: "https://files.test/post.md",
});

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { makeReader } = await import("./views");
const Reader = makeReader();
afterAll(() => GlobalRegistrator.unregister());

async function hydrate(view: React.ReactElement) {
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(view);
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(() => {
    root = hydrateRoot(container, view);
  });
  return {
    container,
    render: (next: React.ReactElement) => act(() => root?.render(next)),
    unmount: async () => {
      await act(() => root?.unmount());
      container.remove();
    },
  };
}

test("a preparing article can fail, retry and disable repeated attempts", async () => {
  const retry = mock(() => undefined);
  const view = (status: string, retrying = false) => (
    <transport.Provider>
      <Reader
        canRetry
        card={
          {
            id: "link",
            type: "link",
            processingStatus: { article: { status } },
          } as never
        }
        onEmit={(event) => (event._tag === "Retried" ? retry() : undefined)}
        retrying={retrying}
      />
    </transport.Provider>
  );
  const { container, render, unmount } = await hydrate(view("pending"));
  try {
    expect(
      container.querySelector("[role=status]")?.getAttribute("aria-label")
    ).toBeTruthy();
    await render(view("failed"));
    await act(() => container.querySelector("button")?.click());
    expect(retry).toHaveBeenCalledTimes(1);
    await render(view("failed", true));
    expect(container.querySelector("button")?.disabled).toBe(true);
    await act(() => container.querySelector("button")?.click());
    expect(retry).toHaveBeenCalledTimes(1);
  } finally {
    await unmount();
  }
});

test("the archived original preserves its address and only intercepts primary and command clicks", async () => {
  const href = "https://example.com/post";
  const open = mock((_url: string) => null);
  const browserOpen = window.open;
  window.open = open as never;
  const { container, unmount } = await hydrate(
    <transport.Provider>
      <Reader
        card={
          {
            archive: { capturedAt: 1 },
            article: {
              key: "post",
              readingMinutes: 1,
              textUrl: "https://files.test/post.md",
            },
            createdAt: 1,
            id: "link",
            type: "link",
            url: href,
          } as never
        }
      />
    </transport.Provider>
  );
  try {
    const anchor = container.querySelector<HTMLAnchorElement>("footer a");
    if (!anchor) {
      throw new Error("Missing article link");
    }
    expect(anchor.href).toBe(href);
    for (const modifiers of [
      {},
      { metaKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ...modifiers,
      });
      await act(() => {
        anchor.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(
        !(
          "shiftKey" in modifiers ||
          "altKey" in modifiers ||
          "button" in modifiers
        )
      );
    }
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[0]?.[0]).toEndWith("/open/link");
  } finally {
    window.open = browserOpen;
    await unmount();
  }
});
