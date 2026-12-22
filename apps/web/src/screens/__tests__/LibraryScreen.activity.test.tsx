import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act, Activity } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createLibrary } = await import("./helpers/library");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

// A page can stay mounted in a hidden <Activity>. Opening a tag
// from Tags reveals the library again with the tag's URL; the library must
// show that URL, not write back the search it showed before it was hidden.
test("a library revealed on a new URL never writes its old search back", async () => {
  const { Library, router, transport } = await createLibrary("/?q=poster");
  transport.seed("getVaultSetup", { status: "ready", startedAt: null });
  transport.seed("listFolders", { items: [] });
  transport.seed("getMe", {
    data: { id: "user_a", email: "a@example.com", canCreateCard: true },
  });
  const library = (mode: "hidden" | "visible") => (
    <Activity mode={mode}>
      <Library />
    </Activity>
  );

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() => root?.render(library("visible")));
  await act(() => root?.render(library("hidden")));
  await act(async () => {
    await router.navigate({ href: "/tags" });
    await router.navigate({ href: "/?tag=design" });
  });

  await act(() => root?.render(library("visible")));

  expect(router.latestLocation.href).toBe("/?tag=design");
  const input = container.querySelector<HTMLInputElement>('input[name="q"]');
  expect(input?.value).toBe("");
  expect(
    container.querySelector('[aria-label="Remove tag filter design"]')
  ).not.toBeNull();
});
