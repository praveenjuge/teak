import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const captured: unknown[][] = [];
mock.module("@teak/shared/clientTelemetry", () => ({
  captureClientException: (...args: unknown[]) => captured.push(args),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { TestRouter, testRouter } = await import("@/__tests__/helpers/router");
const { SidebarProvider } = await import("@/components/ui/sidebar");
const { routerAtom } = await import("@/lib/routerAtom");
const { AppSidebar } = await import("../AppSidebar");
const { EffectView } = await import("@/components/ui/EffectView");

let root: Root | undefined;
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  transport.reset();
  document.body.replaceChildren();
  captured.length = 0;
});
afterAll(() => GlobalRegistrator.unregister());

const folder = {
  cardCount: 12,
  color: null,
  createdAt: 1,
  id: "travel",
  kind: "manual",
  name: "Travel",
  query: null,
  ruleRunId: null,
  rules: null,
  updatedAt: 1,
};

const render = async (path: string, answer: unknown, open = true) => {
  transport.seed("listFolders", answer);
  const router = testRouter(path);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  transport.client.registry.set(routerAtom, router);
  await act(() => router.load());
  await act(async () => {
    root?.render(
      <transport.Provider>
        <TestRouter router={router}>
          <SidebarProvider defaultOpen={open}>
            <a href="/">Everything</a>
            <EffectView component={AppSidebar} props={{}} />
          </SidebarProvider>
        </TestRouter>
      </transport.Provider>
    );
    await transport.settle();
  });
  return router;
};
const link = () =>
  document.querySelector<HTMLAnchorElement>('a[href$="/f/travel"]');
const click = (element: HTMLElement | null | undefined) =>
  act(async () => {
    element?.click();
    await transport.settle();
  });

test("a folder opens in the app, and a modified click is left to the browser", async () => {
  const router = await render("/", { items: [folder] });
  await act(() =>
    link()?.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        metaKey: true,
      })
    )
  );
  expect(router.history.location.pathname).toBe("/");
  await click(link());
  expect(router.history.location.pathname).toBe("/f/travel");
});

test("folders that fail to load leave the rest of the sidebar standing", async () => {
  await render("/", new Error("folders:listFolders failed"));
  expect(document.querySelector("a")?.textContent).toBe("Everything");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't load your folders.Try again"
  );
  expect(captured).toHaveLength(1);
});

test("opening one folder's menu leaves the other folders in place", async () => {
  await render("/", {
    items: [folder, { ...folder, id: "recipes", name: "Recipes" }],
  });
  await click(
    document.querySelector<HTMLElement>('[aria-label="More for Recipes"]')
  );
  await act(transport.settle);
  expect(document.querySelectorAll('a[href*="/f/"]')).toHaveLength(2);
  expect(
    document
      .querySelector('[aria-label="More for Recipes"]')
      ?.getAttribute("aria-expanded")
  ).toBe("true");
});

/** The menu's code loads as it opens, and it runs a pick once it closes. */
const waitFor = async (done: () => boolean) => {
  const deadline = Date.now() + 3000;
  while (!done() && Date.now() < deadline) {
    await act(() => Bun.sleep(20));
  }
};

test("deleting the open folder leaves its page and deletes it", async () => {
  const router = await render("/f/travel", { items: [folder] });
  await click(
    document.querySelector<HTMLElement>('[aria-label="More for Travel"]')
  );
  const remove = () =>
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
      (item) => item.textContent === "Delete"
    );
  await waitFor(() => remove() !== undefined);
  await click(remove());
  const path = () => router.history.location.pathname;
  await waitFor(() => path() === "/" && transport.calls.length > 0);
  expect(path()).toBe("/");
  expect(transport.calls).toMatchObject([
    { args: { params: { folderId: "travel" } }, path: "deleteFolder" },
  ]);
});

test.each([
  ["with folders", [folder]],
  ["without folders", []],
])(
  "leaving the new folder's name with Escape goes back to its button, %s",
  async (_name, items) => {
    await render("/", { items });
    const button = () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (item) =>
          item.dataset.slot !== "sidebar-menu-button" &&
          (item.title || item.textContent) === "New folder"
      );
    await click(button());
    const input = document.querySelector<HTMLInputElement>("form input");
    expect(document.activeElement).toBe(input);
    await act(async () => {
      input?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await transport.settle();
    });
    expect(document.querySelector("form input")).toBeNull();
    expect(document.activeElement).toBe(button() as HTMLElement);
  }
);
