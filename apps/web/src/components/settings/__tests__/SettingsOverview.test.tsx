import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} = await import("@tanstack/react-router");
const { SettingsOverview } = await import("../SettingsOverview");
afterAll(() => GlobalRegistrator.unregister());

test("account escapes profile text during SSR and keeps sign out and usage live after hydration", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
    routeTree: createRootRoute(),
  });
  const signOut = mock(() => undefined);
  const name = '<img src="invalid">';
  const view = (pending: boolean) => (
    <RouterContextProvider router={router}>
      <SettingsOverview
        accountLoading={false}
        cardCount={pending ? 7 : 1}
        email="test@example.com"
        name={name}
        onSignOut={signOut}
        signOutLoading={pending}
      />
    </RouterContextProvider>
  );
  container.innerHTML = renderToString(view(false));
  expect(container.querySelector("#profile img")).toBeNull();
  expect(container.querySelector("#profile")?.textContent).toContain(name);
  expect(
    container.querySelector("a[href='/app/settings/security']")
  ).not.toBeNull();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(() => {
    root = hydrateRoot(container, view(false));
  });
  await window.happyDOM.waitUntilComplete();
  const button = container.querySelector<HTMLButtonElement>("#profile button");
  expect(container.querySelectorAll("#profile")).toHaveLength(1);
  await act(() => button?.click());
  await window.happyDOM.waitUntilComplete();
  expect(signOut).toHaveBeenCalledTimes(1);
  await act(() => root?.render(view(true)));
  await window.happyDOM.waitUntilComplete();
  expect(button?.disabled).toBe(true);
  expect(
    container
      .querySelector('[role="progressbar"]')
      ?.getAttribute("aria-valuenow")
  ).toBe("7");
  await act(() => root?.unmount());
  container.remove();
});
