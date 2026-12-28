import { afterAll, afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const signedOut = mock(() => undefined);
mock.module("@/lib/sign-out-client", () => ({
  signOut: Effect.sync(signedOut),
}));
const { act, openPage, renderHtml, draw } =
  await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { accountQueries } = await import("@/lib/queries/account");
const { SecuritySettings } = await import("../SecuritySettings");

const device = (id: string, name: string) => ({
  id,
  name,
  current: id === "session_A",
  signedInAt: Date.UTC(2026, 11, 14, 1, 2),
  lastActiveAt: Date.UTC(2026, 11, 14, 1, 5),
});
const here = device("session_A", "Current device");
const laptop = device("session_B", "Old laptop");
const grant = (consentId: string, name = "Raycast") => ({
  consentId,
  clientId: "client_RAYCAST",
  name,
  connectedAt: 1,
  lastUsedAt: 2,
});
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  pageInfo: { hasMore: nextCursor !== null, nextCursor },
});
const me = (id: string) => ({ data: { id, email: `${id}@example.test` } });

let root: Page | undefined;
let container: HTMLElement;
/** The devices the API lists, or why it doesn't. */
let sessions: unknown = page([here]);
let write: (path: string, args: unknown) => Promise<unknown>;

const view = draw(SecuritySettings, {});

/** The server's HTML with the account and its devices, then the live page. */
const open = Effect.fnUntraced(function* (first: unknown = page([here])) {
  sessions = first;
  write = () => Promise.resolve(null);
  transport.onCall(({ path, args }) => {
    if (path !== "listSessions") {
      return write(path, args);
    }
    return sessions instanceof Error
      ? Effect.fail(sessions)
      : Effect.succeed(sessions);
  });
  transport.seed("getMe", me("A"));
  transport.client.setQueryData(accountQueries.me().queryKey, me("A"));
  transport.client.setQueryData(accountQueries.sessions().queryKey, {
    pages: [first],
    pageParams: [{ cursor: null, numItems: 25 }],
  });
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
      signedOut.mockClear();
      document.body.replaceChildren();
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const region = (id: string) => {
  const found = container.querySelector(`#${id}`);
  if (!found) {
    throw new Error(`No ${id} section`);
  }
  return found;
};
const buttons = (name: string, within: ParentNode) =>
  [...within.querySelectorAll("button")].filter(
    (button) =>
      (button.getAttribute("aria-label") ?? button.textContent)?.trim() === name
  );
const click = (name: string, within: ParentNode) =>
  act(() =>
    Effect.gen(function* () {
      const [button] = buttons(name, within);
      if (!button) {
        throw new Error(`No button named ${name}`);
      }
      button.click();
      yield* transport.settle();
    })
  );
const dialog = () => {
  const found = document.querySelector('[role="alertdialog"]');
  if (!found) {
    throw new Error("No confirmation");
  }
  return found;
};

// The server can't know the browser's time zone, so a local time it wrote
// would differ from the browser's and break hydration. It writes the line in
// UTC, hidden, so the row wraps as it will once the browser shows local time.
it.live(
  "the server lists the devices with hidden UTC times, and the page shows them",
  () =>
    Effect.gen(function* () {
      const html = yield* open();
      const detail = html.match(/<p[^>]*>Signed in[^<]*<\/p>/)?.[0] ?? "";
      expect(html).toContain("This device");
      // ICU versions differ on whether they join the date and time with “at” or a comma.
      const utc = new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      });
      expect(detail).toContain(`Signed in ${utc.format(here.signedInAt)}`);
      expect(detail).toContain(`Last active ${utc.format(here.lastActiveAt)}`);
      expect(detail).toContain('aria-hidden="true"');
      expect(detail).toContain("unseen");
      expect(region("devices").textContent).toMatch(
        /Signed in .*\d{1,2}:\d{2}/
      );
      expect(region("devices").querySelector(".unseen")).toBeNull();
    })
);

it.live(
  "Try again after a failed device refresh reads the list again, not the next page",
  () =>
    Effect.gen(function* () {
      yield* open(page([here, laptop], "afterOld"));
      sessions = new Error("Fixture outage");
      yield* act(() =>
        Effect.gen(function* () {
          yield* transport.client.invalidateQueries({
            queryKey: accountQueries.sessions().queryKey,
          });
          yield* transport.settle();
        })
      );
      expect(region("devices").textContent).toContain("Could not load devices");
      expect(region("devices").textContent).toContain("Old laptop");
      // The laptop was signed out meanwhile.
      sessions = page([here]);
      yield* click("Try again", region("devices"));
      const lastRead = transport.calls
        .filter(({ path }) => path === "listSessions")
        .at(-1)?.args as { query?: { cursor?: string } } | undefined;
      expect(lastRead?.query?.cursor).toBeUndefined();
      expect(region("devices").textContent).not.toContain("Old laptop");
      expect(region("devices").textContent).not.toContain(
        "Could not load devices"
      );
    })
);

it.live(
  "an account switch discards the last account's apps and pending disconnect",
  () =>
    Effect.gen(function* () {
      yield* open();
      const apps = () => region("connected-apps");
      yield* act(() =>
        Effect.gen(function* () {
          yield* transport.reply(
            "listConnections",
            page([grant("app_consent_A")])
          );
          yield* transport.settle();
        })
      );
      let refuse: (error: Error) => void = () => undefined;
      write = () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        });
      yield* click("Disconnect Raycast", apps());
      yield* click("Disconnect", dialog());
      transport.reset();
      yield* act(() =>
        Effect.gen(function* () {
          transport.client.setQueryData(accountQueries.me().queryKey, me("B"));
          yield* transport.settle();
        })
      );
      expect(apps().textContent).not.toContain("Raycast");
      yield* act(() =>
        Effect.gen(function* () {
          refuse(new Error("Delayed outage"));
          yield* transport.settle();
        })
      );
      expect(apps().textContent).not.toContain("Could not update");
    })
);
