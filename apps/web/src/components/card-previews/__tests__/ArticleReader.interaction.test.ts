import { afterAll, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page, Shown } from "@/__tests__/helpers/page";

// Read with Bun's own streams, before happy-dom replaces them.
const { seedMarkdown } = await import("./seedText");
await Effect.runPromise(seedMarkdown("post", "The post."));

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, renderHtml } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { makeReader } = await import("./views");
const Reader = makeReader();
afterAll(() => GlobalRegistrator.unregister());

const hydrate = Effect.fnUntraced(function* (view: Shown) {
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  let root: Page | undefined;
  yield* act(() => {
    root = openPage(container, transport.client, view);
  });
  return {
    container,
    render: (next: Shown) => act(() => root?.show(next)),
    unmount: Effect.fnUntraced(function* () {
      yield* act(() => root?.close());
      container.remove();
    }),
  };
});

it.live(
  "a preparing article can fail, retry and disable repeated attempts",
  () =>
    Effect.gen(function* () {
      const retry = mock(() => undefined);
      const view = (status: string, retrying = false) =>
        Reader({
          canRetry: true,
          card: {
            id: "link",
            type: "link",
            processingStatus: { article: { status } },
          } as never,
          onEmit: (event) => (event._tag === "Retried" ? retry() : undefined),
          retrying,
        });
      const { container, render, unmount } = yield* hydrate(view("pending"));
      yield* Effect.gen(function* () {
        expect(
          container.querySelector("[role=status]")?.getAttribute("aria-label")
        ).toBeTruthy();
        yield* render(view("failed"));
        yield* act(() => container.querySelector("button")?.click());
        expect(retry).toHaveBeenCalledTimes(1);
        yield* render(view("failed", true));
        expect(container.querySelector("button")?.disabled).toBe(true);
        yield* act(() => container.querySelector("button")?.click());
        expect(retry).toHaveBeenCalledTimes(1);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* unmount();
          })
        )
      );
    })
);

it.live(
  "the archived original preserves its address and only intercepts primary and command clicks",
  () =>
    Effect.gen(function* () {
      const href = "https://example.com/post";
      const open = mock((_url: string) => null);
      const browserOpen = window.open;
      window.open = open as never;
      let intercepted: boolean | undefined;
      // The last to hear a click, which would open the page the app leaves to
      // the browser.
      const instead = (event: Event) => {
        intercepted = event.defaultPrevented;
        event.preventDefault();
      };
      window.addEventListener("click", instead);
      const { container, unmount } = yield* hydrate(
        Reader({
          card: {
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
          } as never,
        })
      );
      yield* Effect.gen(function* () {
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
          yield* act(() => {
            anchor.dispatchEvent(event);
          });
          expect(intercepted).toBe(
            !(
              "shiftKey" in modifiers ||
              "altKey" in modifiers ||
              "button" in modifiers
            )
          );
        }
        expect(open).toHaveBeenCalledTimes(2);
        expect(open.mock.calls[0]?.[0]).toEndWith("/open/link");
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            window.removeEventListener("click", instead);
            window.open = browserOpen;
            yield* unmount();
          })
        )
      );
    })
);
