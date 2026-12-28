import { afterAll, afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

let ended: () => Promise<unknown> = () => Promise.resolve();
const signingOut = mock(() => ended());
mock.module("@/lib/sign-out-client", () => ({
  signOut: Effect.tryPromise(signingOut),
}));
const toast = { error: mock(), success: mock() };
mock.module("@/components/ui/toast", () => ({ toast }));

const { act, openPage, renderHtml, draw } = await import(
  "@/__tests__/helpers/page"
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { testRouter } = await import("@/__tests__/helpers/router");
const { routerAtom } = await import("@/lib/routerAtom");
const { accountQueries } = await import("@/lib/queries/account");
const { shortcutOverlaysAtom } = await import("@/lib/shortcutOverlays");
const { AccountSettings } = await import("../AccountSettings");

const view = draw(AccountSettings, {});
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

let root: Page | undefined;
let container: HTMLElement;
let router: ReturnType<typeof testRouter>;

const open = Effect.fnUntraced(function* (account = me()) {
  router = testRouter("/settings");
  transport.client.registry.set(routerAtom, router.router);
  transport.seed("getMe", account);
  transport.client.setQueryData(accountQueries.me().queryKey, account as never);
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  const html = container.innerHTML;
  yield* act(() => {
    root = openPage(container, transport.client, view);
  });
  yield* act(transport.settle);
  return html;
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      transport.reset();
      document.body.replaceChildren();
      for (const called of [signingOut, toast.error]) {
        called.mockClear();
      }
      ended = () => Promise.resolve();
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const find = <E extends HTMLElement = HTMLElement>(selector: string) => {
  const found = container.querySelector<E>(selector);
  if (!found) {
    throw new Error(`No ${selector}`);
  }
  return found;
};
const click = (selector: string, init: MouseEventInit = {}) =>
  act(() =>
    Effect.gen(function* () {
      find(selector).dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, ...init })
      );
      yield* transport.settle();
    })
  );

it.live("a profile name shows as text, never as markup", () =>
  Effect.gen(function* () {
    const name = '<img src="invalid">';
    const html = yield* open(me({ name }));
    expect(html).not.toContain("<img");
    expect(find("#profile").textContent).toContain(name);
    expect(container.querySelector("#profile img")).toBeNull();
    expect(container.querySelectorAll("#profile")).toHaveLength(1);
  })
);

it.live("a free account shows its usage and a way to upgrade", () =>
  Effect.gen(function* () {
    yield* open();
    expect(find('[role="progressbar"]').getAttribute("aria-valuenow")).toBe(
      "7"
    );
    yield* click('#usage a[href="/app/settings/plan"]');
    expect(router.pathname()).toBe("/settings/plan");
  })
);

it.live("links go through the router and leave modified clicks alone", () =>
  Effect.gen(function* () {
    yield* open();
    yield* click('a[href="/app/settings/security"]', { metaKey: true });
    expect(router.pathname()).toBe("/settings");
    yield* click('a[href="/app/settings/security"]');
    expect(router.pathname()).toBe("/settings/security");
  })
);

it.live("signs out once, and offers it again when that fails", () =>
  Effect.gen(function* () {
    yield* open();
    let fail: () => void = () => undefined;
    ended = () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error("offline"));
      });
    yield* click("#profile button");
    expect(find<HTMLButtonElement>("#profile button").disabled).toBe(true);
    yield* click("#profile button");
    expect(signingOut).toHaveBeenCalledTimes(1);
    yield* act(() =>
      Effect.gen(function* () {
        fail();
        yield* transport.settle();
      })
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(find<HTMLButtonElement>("#profile button").disabled).toBe(false);
  })
);

it.live(
  "the shortcuts button has focus as it opens them, so it gets it back",
  () =>
    Effect.gen(function* () {
      yield* open();
      yield* click("#shortcuts button");
      const { open: shown, returnTo } =
        transport.client.registry.get(shortcutOverlaysAtom);
      expect(shown).toBe("shortcuts");
      expect(returnTo).toBe(find("#shortcuts button"));
      expect(document.activeElement).toBe(find("#shortcuts button"));
    })
);

it.live("a read that fails with nothing to show offers to try again", () =>
  Effect.gen(function* () {
    yield* open();
    yield* act(() =>
      Effect.gen(function* () {
        yield* transport.reply("listApiKeys", new Error("offline"));
        yield* transport.settle();
      })
    );
    expect(find('[role="alert"]').textContent).toContain("Try again");
    expect(container.querySelector("#profile")).toBeNull();
  })
);
