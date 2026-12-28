import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const captured: unknown[][] = [];
mock.module("@teak/shared/telemetry/clientTelemetry", () => ({
  captureClientException: (...args: unknown[]) => captured.push(args),
}));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { testRouter } = await import("@/__tests__/helpers/router");
const { sidebarAtom } = await import("@/lib/sidebarAtom");
const { routerAtom } = await import("@/lib/routerAtom");
const { AppSidebar } = await import("../AppSidebar");

let root: Page | undefined;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      transport.reset();
      document.body.replaceChildren();
      captured.length = 0;
    })
  )
);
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

const render = Effect.fnUntraced(function* (
  path: string,
  answer: unknown,
  open = true
) {
  transport.seed("listFolders", answer);
  const router = testRouter(path);
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  transport.client.registry.set(routerAtom, router.router);
  transport.client.registry.set(sidebarAtom, {
    isMobile: false,
    isResizing: false,
    open,
    openMobile: false,
    width: 224,
  });
  yield* act(() =>
    Effect.gen(function* () {
      root?.show(draw(AppSidebar, {}));
      yield* transport.settle();
    })
  );
  return router;
});
const link = () =>
  document.querySelector<HTMLAnchorElement>('a[href$="/f/travel"]');
const click = (element: HTMLElement | null | undefined) =>
  act(() =>
    Effect.gen(function* () {
      element?.click();
      yield* transport.settle();
    })
  );

it.live(
  "a folder opens in the app, and a modified click is left to the browser",
  () =>
    Effect.gen(function* () {
      const router = yield* render("/", { items: [folder] });
      yield* act(() =>
        link()?.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            metaKey: true,
          })
        )
      );
      expect(router.pathname()).toBe("/");
      yield* click(link());
      expect(router.pathname()).toBe("/f/travel");
    })
);

it.live("folders that fail to load say so, with a way to try again", () =>
  Effect.gen(function* () {
    yield* render("/", new Error("folders:listFolders failed"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't load your folders.Try again"
    );
    expect(captured).toHaveLength(1);
  })
);

it.live("opening one folder's menu leaves the other folders in place", () =>
  Effect.gen(function* () {
    yield* render("/", {
      items: [folder, { ...folder, id: "recipes", name: "Recipes" }],
    });
    yield* click(
      document.querySelector<HTMLElement>('[aria-label="More for Recipes"]')
    );
    yield* act(transport.settle);
    expect(document.querySelectorAll('a[href*="/f/"]')).toHaveLength(2);
    expect(
      document
        .querySelector('[aria-label="More for Recipes"]')
        ?.getAttribute("aria-expanded")
    ).toBe("true");
  })
);

/** The menu's code loads as it opens, and it runs a pick once it closes. */
const waitFor = Effect.fnUntraced(function* (done: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!done() && Date.now() < deadline) {
    yield* act(() => Effect.sleep(20));
  }
});

it.live("deleting the open folder leaves its page and deletes it", () =>
  Effect.gen(function* () {
    const router = yield* render("/f/travel", { items: [folder] });
    yield* click(
      document.querySelector<HTMLElement>('[aria-label="More for Travel"]')
    );
    const remove = () =>
      [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
        (item) => item.textContent === "Delete"
      );
    yield* waitFor(() => remove() !== undefined);
    yield* click(remove());
    const path = () => router.pathname();
    yield* waitFor(() => path() === "/" && transport.calls.length > 0);
    expect(path()).toBe("/");
    expect(transport.calls).toMatchObject([
      { args: { params: { folderId: "travel" } }, path: "deleteFolder" },
    ]);
  })
);

test.each([
  ["with folders", [folder]],
  ["without folders", []],
])(
  "leaving the new folder's name with Escape goes back to its button, %s",
  (_name, items) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          yield* render("/", { items });
          const button = () =>
            [...document.querySelectorAll<HTMLButtonElement>("button")].find(
              (item) =>
                item.dataset.slot !== "sidebar-menu-button" &&
                (item.title || item.textContent) === "New folder"
            );
          yield* click(button());
          const input = document.querySelector<HTMLInputElement>("form input");
          expect(document.activeElement).toBe(input);
          yield* act(() =>
            Effect.gen(function* () {
              input?.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
              );
              yield* transport.settle();
            })
          );
          expect(document.querySelector("form input")).toBeNull();
          expect(document.activeElement).toBe(button() as HTMLElement);
        })
      )
    )
);
