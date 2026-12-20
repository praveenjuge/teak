import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { ArticleReader } = await import("../ArticleReader");
const { ArticleFooter } = await import("../ArticleReaderView");
const { EffectView } = await import("../../ui/EffectView");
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
      <ArticleReader
        card={
          {
            id: "link",
            type: "link",
            processingStatus: { article: { status } },
          } as never
        }
        onRetry={retry}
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
  const open = mock(() => undefined);
  const { container, unmount } = await hydrate(
    <EffectView
      component={ArticleFooter}
      onEmit={open}
      props={{
        archived: true,
        href,
        shortened: null,
        savedFrom: "Saved · {link}Open{link}",
      }}
    />
  );
  try {
    const anchor = container.querySelector("a");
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
  } finally {
    await unmount();
  }
});
