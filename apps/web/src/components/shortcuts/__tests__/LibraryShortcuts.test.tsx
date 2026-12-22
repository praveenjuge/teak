import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

mock.module(
  "../../command-palette/CommandPalette",
  () => new Promise(() => undefined)
);

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { isApplePlatform } = await import("@/lib/platform");
const { testRouter } = await import("@/__tests__/helpers/router");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { routerAtom } = await import("@/lib/routerAtom");
const { LibraryShortcuts, shortcutServices } = await import(
  "../LibraryShortcuts"
);
const { EffectView } = await import("@/components/ui/EffectView");
const { useAppScoped } = await import("@/lib/appStore/useAppEffects");
await import("../ShortcutsSheet");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function Shortcuts() {
  useAppScoped(() => shortcutServices, []);
  return <EffectView component={LibraryShortcuts} props={{}} />;
}

async function renderShortcuts() {
  const transport = await createAppTransport();
  const router = testRouter("/tags");
  transport.client.registry.set(routerAtom, router);
  await act(() => router.load());
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() =>
    root?.render(
      <transport.Provider>
        <Shortcuts />
      </transport.Provider>
    )
  );
  return () => router.history.location.pathname;
}

const press = (key: string, modifier = false) =>
  act(async () => {
    const apple = isApplePlatform();
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ctrlKey: modifier && !apple,
        key,
        metaKey: modifier && apple,
      })
    );
    await Bun.sleep(50);
  });
const sheet = () =>
  document.querySelector("[data-keyboard-shortcuts-dialog][data-open]");

test("go-to shortcuts run while the palette is closed", async () => {
  const path = await renderShortcuts();
  await press("g");
  await press("f");
  expect(path()).toBe("/favorites");
});

test("keys typed while the palette is still loading stay out of the library", async () => {
  const path = await renderShortcuts();
  await press("k", true);
  await press("g");
  await press("f");
  expect(path()).toBe("/tags");
});

test("? lists the shortcuts, and a shortcut pressed there closes the list first", async () => {
  const path = await renderShortcuts();
  await press("?");
  expect(sheet()?.textContent).toContain("Keyboard shortcuts");
  await press("g");
  await press("f");
  await act(() => Bun.sleep(100));
  expect(sheet()).toBeNull();
  expect(path()).toBe("/favorites");
});
