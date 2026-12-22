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
const { SidebarFolders } = await import("../SidebarFolders");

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
  const show = (active: string | null) =>
    act(async () => {
      root?.render(
        <transport.Provider>
          <TestRouter router={router}>
            <SidebarProvider defaultOpen={open}>
              <a href="/">Everything</a>
              <SidebarFolders activeFolderId={active} />
            </SidebarProvider>
          </TestRouter>
        </transport.Provider>
      );
      await transport.settle();
    });
  await show(path.startsWith("/f/") ? "travel" : null);
  return { router, show };
};
const link = () =>
  document.querySelector<HTMLAnchorElement>('a[href$="/f/travel"]');
const click = (element: HTMLElement | null | undefined) =>
  act(async () => {
    element?.click();
    await transport.settle();
  });

test("a folder opens in the app, and a modified click is left to the browser", async () => {
  const { router } = await render("/", { items: [folder] });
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

test("the open folder is deleted only once its page has been left", async () => {
  const { router, show } = await render("/f/travel", { items: [folder] });
  await click(
    document.querySelector<HTMLElement>('[aria-label="More for Travel"]')
  );
  await act(transport.settle);
  const remove = [
    ...document.querySelectorAll<HTMLElement>("[role=menuitem]"),
  ].find((item) => item.textContent === "Delete");
  await click(remove);
  expect(router.history.location.pathname).toBe("/");
  expect(transport.calls).toHaveLength(0);
  await show(null);
  expect(transport.calls).toMatchObject([
    { args: { params: { folderId: "travel" } }, path: "deleteFolder" },
  ]);
});
