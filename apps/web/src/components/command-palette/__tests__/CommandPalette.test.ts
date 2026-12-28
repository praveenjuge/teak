import { afterAll, afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { testRouter } = await import("@/__tests__/helpers/router");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { routerAtom } = await import("@/lib/routerAtom");
const { shortcutOverlaysAtom } = await import("@/lib/shortcutOverlays");
const { CommandPalette } = await import("../CommandPalette");

const transport = await createAppTransport();
let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
      transport.reset();
    })
  )
);

afterAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => GlobalRegistrator.unregister());
    })
  )
);

const openPalette = Effect.fnUntraced(function* () {
  transport.seed("listFolders", { items: [{ id: "f1", name: "Reading" }] });
  const router = testRouter("/tags");
  transport.client.registry.set(routerAtom, router.router);
  transport.client.registry.set(shortcutOverlaysAtom, {
    ...transport.client.registry.get(shortcutOverlaysAtom),
    open: "palette",
  });
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  yield* act(() => root?.show(draw(CommandPalette, {})));
  yield* act(transport.settle);
  return router;
});

const rows = () =>
  [...document.querySelectorAll('[data-slot="command-item"]')].map(
    (row) => row.textContent
  );

const type = Effect.fnUntraced(function* (words: string) {
  const input = document.querySelector<HTMLInputElement>(
    '[data-slot="command-input"]'
  );
  yield* act(() =>
    Effect.gen(function* () {
      if (input) {
        input.value = words;
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      }
      yield* transport.settle();
    })
  );
});

it.live("typing narrows the rows at once and finds cards after a pause", () =>
  Effect.gen(function* () {
    yield* openPalette();
    expect(rows().join()).toContain("Reading");
    transport.seed("listLibraryCards", {
      items: [{ id: "c1", metadataTitle: "Rust book", type: "link" }],
      pageInfo: { hasMore: false, nextCursor: null },
    });
    yield* type("rust");
    expect(rows().join()).not.toContain("Reading");
    expect(document.querySelector('[role="status"]')).not.toBeNull();
    yield* act(() => Effect.sleep(400));
    expect(rows().join()).toContain("Rust book");
  })
);

it.live(
  "picking a row closes the palette, and its command runs once it closed",
  () =>
    Effect.gen(function* () {
      const router = yield* openPalette();
      yield* type("reading");
      const row = document.querySelector<HTMLElement>(
        '[data-slot="command-item"]'
      );
      yield* act(() =>
        Effect.gen(function* () {
          row?.click();
          yield* transport.settle();
        })
      );
      expect(
        transport.client.registry.get(shortcutOverlaysAtom).open
      ).toBeNull();
      yield* act(() => Effect.sleep(300));
      expect(router.pathname()).toBe("/f/f1");
    })
);
