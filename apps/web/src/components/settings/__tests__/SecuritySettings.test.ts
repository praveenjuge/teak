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
const { act, openPage, renderHtml, draw } = await import(
  "@/__tests__/helpers/page"
);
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
const writes = () =>
  transport.calls
    .filter(({ path }) => path !== "listSessions")
    .map(({ path, args }) => [path, args]);
const connectionReads = () =>
  transport.requests.filter(({ path }) => path === "listConnections");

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
      expect(detail).toContain("invisible");
      expect(region("devices").textContent).toMatch(
        /Signed in .*\d{1,2}:\d{2}/
      );
      expect(region("devices").querySelector(".invisible")).toBeNull();
    })
);

it.live("this device comes first, and Sign out asks before it acts", () =>
  Effect.gen(function* () {
    yield* open(page([laptop, here]));
    const names = [...region("devices").querySelectorAll("li")].map(
      (row) => row.textContent
    );
    expect(names[0]).toContain("Current device");
    yield* click("Sign out Current device (this device)", region("devices"));
    expect(dialog().textContent).toContain("Sign out of this device?");
    yield* click("Cancel", dialog());
    expect(writes()).toEqual([]);
    expect(signedOut).not.toHaveBeenCalled();
  })
);

it.live(
  "signing out another device removes it and moves focus to the next row",
  () =>
    Effect.gen(function* () {
      yield* open(page([here, laptop, device("session_C", "Phone")]));
      sessions = page([here, device("session_C", "Phone")]);
      yield* click("Sign out Old laptop", region("devices"));
      yield* click("Sign out", dialog());
      expect(writes()).toEqual([
        ["revokeSession", { params: { sessionId: "session_B" } }],
      ]);
      expect(region("devices").textContent).not.toContain("Old laptop");
      expect(document.activeElement).toBe(
        buttons("Sign out Phone", region("devices"))[0]
      );
      expect(signedOut).not.toHaveBeenCalled();
    })
);

it.live("signing out this device signs out here too", () =>
  Effect.gen(function* () {
    yield* open();
    yield* click("Sign out Current device (this device)", region("devices"));
    yield* click("Sign out", dialog());
    expect(writes()).toEqual([
      ["revokeSession", { params: { sessionId: "session_A" } }],
    ]);
    expect(signedOut).toHaveBeenCalledTimes(1);
  })
);

it.live("Sign out other devices says how many went", () =>
  Effect.gen(function* () {
    yield* open(page([here, laptop]));
    write = () => Promise.resolve({ hasMore: false, revokedCount: 1 });
    sessions = page([here]);
    yield* click("Sign out other devices", region("devices"));
    yield* click("Sign out other devices", dialog());
    expect(writes()).toEqual([["revokeOtherSessions", {}]]);
    expect(region("devices").textContent).not.toContain("Old laptop");
    expect(region("devices").textContent).toContain(
      "Signed out 1 other device."
    );
    expect(buttons("Sign out other devices", region("devices"))).toHaveLength(
      0
    );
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
  "a failed app list can be tried again, and pages separate same-client grants",
  () =>
    Effect.gen(function* () {
      yield* open();
      const apps = () => region("connected-apps");
      expect(apps().textContent).toContain("Loading apps");
      yield* act(() =>
        Effect.gen(function* () {
          yield* transport.reply(
            "listConnections",
            new Error("Fixture outage")
          );
          yield* transport.settle();
        })
      );
      expect(apps().textContent).toContain("Could not load apps");
      expect(region("devices").textContent).toContain("Current device");
      yield* click("Try again", apps());
      expect(connectionReads()).toHaveLength(2);
      yield* act(() =>
        Effect.gen(function* () {
          yield* transport.reply("listConnections", page([], "afterRevoked"));
          yield* transport.settle();
        })
      );
      expect(apps().textContent).not.toContain("No apps are connected");
      expect(apps().textContent).not.toContain("Could not load apps");
      yield* click("Show more apps", apps());
      yield* act(() =>
        Effect.gen(function* () {
          yield* transport.reply(
            "listConnections",
            page([grant("app_consent_A"), grant("app_consent_B")]),
            ({ query }) =>
              (query as { cursor?: string }).cursor === "afterRevoked"
          );
          yield* transport.settle();
        })
      );
      expect(buttons("Disconnect Raycast", apps())).toHaveLength(2);
      expect(apps().textContent).not.toContain("app_consent_");
    })
);

it.live(
  "a refused disconnect keeps the app, and the next one removes only it",
  () =>
    Effect.gen(function* () {
      yield* open();
      const apps = () => region("connected-apps");
      yield* act(() =>
        Effect.gen(function* () {
          yield* transport.reply(
            "listConnections",
            page([grant("app_consent_A"), grant("app_consent_B")])
          );
          yield* transport.settle();
        })
      );
      write = () => Promise.reject(new Error("Fixture outage"));
      yield* click("Disconnect Raycast", apps());
      expect(dialog().textContent).toContain("Disconnect Raycast?");
      expect(writes()).toEqual([]);
      yield* click("Disconnect", dialog());
      expect(apps().textContent).toContain("Could not update");
      expect(buttons("Disconnect Raycast", apps())).toHaveLength(2);
      write = () => Promise.resolve(null);
      yield* click("Disconnect Raycast", apps());
      yield* click("Disconnect", dialog());
      expect(writes().at(-1)).toEqual([
        "disconnectConnection",
        { params: { consentId: "app_consent_A" } },
      ]);
      expect(buttons("Disconnect Raycast", apps())).toHaveLength(1);
      expect(apps().textContent).not.toContain("Could not update");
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
