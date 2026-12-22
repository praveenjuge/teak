import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { testRouter } = await import("@/__tests__/helpers/router");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { EffectView } = await import("@/components/ui/EffectView");
const { routerAtom } = await import("@/lib/routerAtom");
const { shortcutOverlaysAtom } = await import("@/lib/shortcutOverlays");
const { CommandPalette } = await import("../CommandPalette");

const transport = await createAppTransport();
let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  transport.reset();
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const openPalette = async () => {
  transport.seed("listFolders", { items: [{ id: "f1", name: "Reading" }] });
  const router = testRouter("/tags");
  transport.client.registry.set(routerAtom, router);
  await act(() => router.load());
  transport.client.registry.set(shortcutOverlaysAtom, {
    ...transport.client.registry.get(shortcutOverlaysAtom),
    open: "palette",
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() =>
    root?.render(
      <transport.Provider>
        <EffectView component={CommandPalette} props={{}} />
      </transport.Provider>
    )
  );
  await act(transport.settle);
  return router;
};

const rows = () =>
  [...document.querySelectorAll('[data-slot="command-item"]')].map(
    (row) => row.textContent
  );

const type = async (words: string) => {
  const input = document.querySelector<HTMLInputElement>(
    '[data-slot="command-input"]'
  );
  await act(async () => {
    if (input) {
      input.value = words;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    await transport.settle();
  });
};

test("typing narrows the rows at once and finds cards after a pause", async () => {
  await openPalette();
  expect(rows().join()).toContain("Reading");
  transport.seed("listLibraryCards", {
    items: [{ id: "c1", metadataTitle: "Rust book", type: "link" }],
    pageInfo: { hasMore: false, nextCursor: null },
  });
  await type("rust");
  expect(rows().join()).not.toContain("Reading");
  expect(document.querySelector('[role="status"]')).not.toBeNull();
  await act(() => Bun.sleep(400));
  expect(rows().join()).toContain("Rust book");
});

test("picking a row closes the palette, and its command runs once it closed", async () => {
  const router = await openPalette();
  await type("reading");
  const row = document.querySelector<HTMLElement>('[data-slot="command-item"]');
  await act(async () => {
    row?.click();
    await transport.settle();
  });
  expect(transport.client.registry.get(shortcutOverlaysAtom).open).toBeNull();
  await act(() => Bun.sleep(300));
  expect(router.history.location.pathname).toBe("/f/f1");
});
