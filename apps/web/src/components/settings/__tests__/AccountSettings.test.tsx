import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let ended: () => Promise<unknown> = () => Promise.resolve();
const signingOut = mock(() => ended());
mock.module("@/lib/sign-out-client", () => ({
  signOut: Effect.tryPromise(signingOut),
}));
const toast = { error: mock(), success: mock() };
mock.module("@/components/ui/toast", () => ({ toast }));

const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { testRouter } = await import("@/__tests__/helpers/router");
const { routerAtom } = await import("@/lib/routerAtom");
const { accountQueries } = await import("@/lib/queries/account");
const { EffectView } = await import("@/components/ui/EffectView");
const { shortcutOverlaysAtom } = await import("@/lib/shortcutOverlays");
const { AccountSettings } = await import("../AccountSettings");

const view = (
  <transport.Provider>
    <EffectView component={AccountSettings} props={{}} />
  </transport.Provider>
);
const me = (data: object = {}) => ({
  data: {
    cardCount: 7,
    email: "test@example.com",
    id: "A",
    name: "Ada",
    plan: "free",
    ...data,
  },
});

let root: Root | undefined;
let container: HTMLElement;
let router: ReturnType<typeof testRouter>;

const open = async (account = me()) => {
  router = testRouter("/settings");
  transport.client.registry.set(routerAtom, router);
  transport.seed("getMe", account);
  transport.client.setQueryData(accountQueries.me().queryKey, account as never);
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(view);
  const html = container.innerHTML;
  await act(() => {
    root = hydrateRoot(container, view);
  });
  await act(transport.settle);
  return html;
};
afterEach(async () => {
  await act(() => root?.unmount());
  transport.reset();
  document.body.replaceChildren();
  for (const called of [signingOut, toast.error]) {
    called.mockClear();
  }
  ended = () => Promise.resolve();
});
afterAll(() => GlobalRegistrator.unregister());

const find = <E extends HTMLElement = HTMLElement>(selector: string) => {
  const found = container.querySelector<E>(selector);
  if (!found) {
    throw new Error(`No ${selector}`);
  }
  return found;
};
const click = (selector: string, init: MouseEventInit = {}) =>
  act(async () => {
    find(selector).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ...init })
    );
    await transport.settle();
  });

test("a profile name shows as text, never as markup", async () => {
  const name = '<img src="invalid">';
  const html = await open(me({ name }));
  expect(html).not.toContain("<img");
  expect(find("#profile").textContent).toContain(name);
  expect(container.querySelector("#profile img")).toBeNull();
  expect(container.querySelectorAll("#profile")).toHaveLength(1);
});

test("a free account shows its usage and a way to upgrade", async () => {
  await open();
  expect(find('[role="progressbar"]').getAttribute("aria-valuenow")).toBe("7");
  await click('#usage a[href="/app/settings/plan"]');
  expect(router.state.location.pathname).toBe("/settings/plan");
});

test("links go through the router and leave modified clicks alone", async () => {
  await open();
  await click('a[href="/app/settings/security"]', { metaKey: true });
  expect(router.state.location.pathname).toBe("/settings");
  await click('a[href="/app/settings/security"]');
  expect(router.state.location.pathname).toBe("/settings/security");
});

test("signs out once, and offers it again when that fails", async () => {
  await open();
  let fail: () => void = () => undefined;
  ended = () =>
    new Promise((_, reject) => {
      fail = () => reject(new Error("offline"));
    });
  await click("#profile button");
  expect(find<HTMLButtonElement>("#profile button").disabled).toBe(true);
  await click("#profile button");
  expect(signingOut).toHaveBeenCalledTimes(1);
  await act(async () => {
    fail();
    await transport.settle();
  });
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(find<HTMLButtonElement>("#profile button").disabled).toBe(false);
});

test("the shortcuts button has focus as it opens them, so it gets it back", async () => {
  await open();
  await click("#shortcuts button");
  const { open: shown, returnTo } =
    transport.client.registry.get(shortcutOverlaysAtom);
  expect(shown).toBe("shortcuts");
  expect(returnTo).toBe(find("#shortcuts button"));
  expect(document.activeElement).toBe(find("#shortcuts button"));
});

test("a read that fails with nothing to show offers to try again", async () => {
  await open();
  await act(async () => {
    await transport.reply("listApiKeys", new Error("offline"));
    await transport.settle();
  });
  expect(find('[role="alert"]').textContent).toContain("Try again");
  expect(container.querySelector("#profile")).toBeNull();
});
