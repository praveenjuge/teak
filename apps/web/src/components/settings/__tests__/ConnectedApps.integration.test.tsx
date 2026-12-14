import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SecurityConnections } = await import("../SecurityConnections");
const { useSettingsController } = await import(
  "../../../hooks/useSettingsController"
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");

let root: Root | undefined;
let container: HTMLDivElement;
let latest: ReturnType<typeof useSettingsController>;
const page = (rows: unknown[]) => ({
  items: rows,
  pageInfo: { hasMore: false, nextCursor: null },
});
const grants = [
  {
    consentId: "app_consent_A",
    clientId: "client_RAYCAST",
    name: "Raycast",
    connectedAt: 1,
    lastUsedAt: 2,
  },
  {
    consentId: "app_consent_B",
    clientId: "client_RAYCAST",
    name: "Raycast",
    connectedAt: 3,
    lastUsedAt: 4,
  },
];
let transport: Awaited<ReturnType<typeof createAppTransport>>;

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container.remove();
  transport.client.clear();
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

async function mount() {
  transport = await createAppTransport();
  transport.seed("getMe", { data: { id: "A", email: "fixture@example.test" } });
  transport.seed("listApiKeys", { items: [] });
  transport.seed("getLatestExport", {
    job: null,
    canStartNew: true,
    nextAvailableAt: null,
  });
  transport.onCall(async (call) =>
    call.path === "listSessions"
      ? page([
          {
            id: "session_A",
            name: "Current device",
            current: true,
            signedInAt: 1,
          },
        ])
      : null
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  function Fixture() {
    latest = useSettingsController({
      onDeleteAccount: Effect.void,
      onOpenExternal: () => undefined,
      onSignOut: Effect.void,
    });
    return (
      <SecurityConnections
        connectionIdentity={latest.connectionIdentity}
        onLoadMoreSessions={latest.loadMoreSessions}
        onRetrySessions={latest.retrySessions}
        onRevokeConnection={latest.handleRevokeOAuthConnection}
        onRevokeSession={latest.handleRevokeSession}
        sessions={latest.sessions}
        sessionsError={latest.sessionsError}
        sessionsHasMore={latest.sessionsHasMore}
        sessionsLoadingMore={latest.sessionsLoadingMore}
      />
    );
  }
  await act(() =>
    root?.render(
      <transport.Provider>
        <Fixture />
      </transport.Provider>
    )
  );
  await act(transport.settle);
  await act(transport.settle);
}
function region(name: string) {
  const element = [
    ...container.querySelectorAll("section[aria-labelledby]"),
  ].find(
    (section) =>
      container.querySelector(`#${section.getAttribute("aria-labelledby")}`)
        ?.textContent === name
  );
  if (!element) {
    throw new Error(`Missing ${name} region`);
  }
  return element;
}
function buttons(name: string, parent = region("Connected apps")) {
  return [...parent.querySelectorAll("button")].filter(
    (button) =>
      (button.getAttribute("aria-label") ?? button.textContent)?.trim() === name
  );
}
async function click(name: string, parent?: Element) {
  const button = buttons(name, parent)[0];
  expect(button).toBeDefined();
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}
function confirmation() {
  const dialog = document.querySelector('[role="alertdialog"]');
  if (!dialog) {
    throw new Error("No confirmation is open");
  }
  return dialog;
}
async function clickAndConfirm(name: string, confirmLabel: string) {
  await click(name);
  const button = [...confirmation().querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === confirmLabel
  );
  expect(button).toBeDefined();
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
}

test("cached app retry retains devices and pages separate same-client grants", async () => {
  await mount();
  expect(region("Connected apps").textContent).toContain("Loading apps");
  await act(() =>
    transport.reply("listConnections", new Error("Fixture outage"))
  );
  expect(region("Connected apps").textContent).toContain("Could not load apps");
  expect(region("Devices").textContent).toContain("Current device");
  const original = transport.requests.find(
    (entry) => entry.path === "listConnections"
  )!;
  await click("Try again");
  const retries = transport.requests.filter(
    (entry) => entry.path === "listConnections"
  );
  expect(retries).toHaveLength(2);
  expect(retries[1].args).not.toEqual(original.args);
  await act(() =>
    transport.reply(
      "listConnections",
      { items: [], pageInfo: { hasMore: true, nextCursor: "afterRevoked" } },
      (args) => args.retryKey === retries[1].args.retryKey
    )
  );
  expect(region("Connected apps").textContent).not.toContain(
    "No apps are connected"
  );
  await click("Show more apps");
  await act(() =>
    transport.reply(
      "listConnections",
      page(grants),
      (args) =>
        (args.query as { cursor?: string } | undefined)?.cursor ===
        "afterRevoked"
    )
  );
  expect(buttons("Disconnect Raycast")).toHaveLength(2);
  expect(region("Connected apps").textContent).not.toContain("Full access");
  expect(region("Connected apps").textContent).not.toContain("app_consent_");
  let failDisconnect!: (error: Error) => void;
  const rejectedDisconnect = new Promise<null>((_resolve, reject) => {
    failDisconnect = reject;
  });
  transport.onCall(() => rejectedDisconnect);
  const callsBeforeAsking = transport.calls.length;
  await click("Disconnect Raycast");
  expect(confirmation().textContent).toContain("Disconnect Raycast?");
  expect(transport.calls).toHaveLength(callsBeforeAsking);
  await clickAndConfirm("Disconnect Raycast", "Disconnect");
  expect(buttons("Disconnect Raycast")[0].disabled).toBe(true);
  await act(async () => {
    failDisconnect(new Error("Mutation outage"));
    await rejectedDisconnect.catch(() => undefined);
  });
  expect(region("Connected apps").textContent).toContain("Could not update");
  expect(buttons("Disconnect Raycast")).toHaveLength(2);
  transport.onCall(async (call) =>
    call.path === "listSessions" ? page([]) : null
  );
  // What the server lists once Raycast is gone. The disconnect's refetch
  // reads every page again: the first is still the empty one whose cursor
  // points here, so this answers the second.
  await transport.reply(
    "listConnections",
    page([{ ...grants[1], clientId: "client_OTHER", name: "Other app" }]),
    (args) =>
      (args.query as { cursor?: string } | undefined)?.cursor === "afterRevoked"
  );
  await clickAndConfirm("Disconnect Raycast", "Disconnect");
  // The failed disconnect also refreshed the devices, which can answer later.
  expect(
    transport.calls.filter((call) => call.path !== "listSessions").at(-1)
  ).toEqual({
    kind: "mutation",
    path: "disconnectConnection",
    args: { params: { consentId: "app_consent_A" } },
  });
  await act(transport.settle);
  expect(buttons("Disconnect Raycast")).toHaveLength(0);
  expect(buttons("Disconnect Other app")).toHaveLength(1);
});

test("an account switch discards pending disconnect UI and rejects a stale callback", async () => {
  await mount();
  await act(() => transport.reply("listConnections", page(grants)));
  const oldRevoke = latest.handleRevokeOAuthConnection;
  let reject!: (error: Error) => void;
  transport.onCall(async (call) =>
    call.path === "disconnectConnection"
      ? new Promise((_resolve, fail) => {
          reject = fail;
        })
      : page([])
  );
  await clickAndConfirm("Disconnect Raycast", "Disconnect");
  await act(() =>
    transport.reply("getMe", { data: { id: "B", email: "b@example.test" } })
  );
  expect(region("Connected apps").textContent).not.toContain("Raycast");
  expect(region("Connected apps").textContent).toContain("Loading apps");
  const request = transport.requests
    .filter((entry) => entry.path === "listConnections")
    .at(-1)!;
  await act(() =>
    transport.reply(
      "listConnections",
      page([{ ...grants[0], name: "B fixture app" }]),
      (args) => args.retryKey === request.args.retryKey
    )
  );
  await act(() => reject(new Error("Delayed outage")));
  expect(region("Connected apps").textContent).not.toContain(
    "Could not update"
  );
  expect(buttons("Disconnect B fixture app")[0].disabled).toBe(false);
  const before = transport.calls.length;
  await expect(
    Effect.runPromise(oldRevoke({ consentId: "app_consent_A" }))
  ).rejects.toThrow("account changed");
  expect(transport.calls).toHaveLength(before);
  transport.onCall(async (call) =>
    call.path === "listSessions" ? page([]) : null
  );
  await act(() =>
    transport.reply("getMe", { data: { id: "A", email: "a@example.test" } })
  );
  const returnedAccountCalls = transport.calls.length;
  await expect(
    Effect.runPromise(oldRevoke({ consentId: "app_consent_A" }))
  ).rejects.toThrow("account changed");
  expect(transport.calls).toHaveLength(returnedAccountCalls);
});

test("devices show their sign-in time, and Sign out asks before it acts", async () => {
  await mount();
  const devices = region("Devices");
  expect(devices.textContent).toMatch(/Signed in .*\d{1,2}:\d{2}/);
  const before = transport.calls.length;
  await click("Sign out Current device (this device)", devices);
  expect(confirmation().textContent).toContain("Sign out of this device?");
  expect(transport.calls).toHaveLength(before);
  const cancel = [...confirmation().querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === "Cancel"
  );
  await act(async () => {
    cancel?.click();
    await Promise.resolve();
  });
  expect(transport.calls.some((call) => call.path === "revokeSession")).toBe(
    false
  );
});

test("Try again after a failed device refresh reads the list again, not the next page", async () => {
  await mount();
  const device = (id: string, name: string) => ({
    id,
    name,
    current: id === "session_A",
    signedInAt: 1,
  });
  transport.onCall((call) =>
    Promise.resolve(
      call.path === "listSessions"
        ? {
            items: [
              device("session_A", "Current device"),
              device("session_B", "Old laptop"),
            ],
            pageInfo: { hasMore: true, nextCursor: "afterOld" },
          }
        : null
    )
  );
  await act(() => Effect.runPromise(latest.refreshSessions()));
  await act(transport.settle);
  expect(region("Devices").textContent).toContain("Old laptop");

  transport.onCall((call) =>
    call.path === "listSessions"
      ? Promise.reject(new Error("Fixture outage"))
      : Promise.resolve(null)
  );
  await act(() => Effect.runPromise(latest.refreshSessions()));
  await act(transport.settle);
  expect(region("Devices").textContent).toContain("Could not load devices");

  // The laptop was signed out meanwhile.
  transport.onCall(async (call) =>
    call.path === "listSessions"
      ? page([device("session_A", "Current device")])
      : null
  );
  await click("Try again", region("Devices"));
  await act(transport.settle);
  const lastRead = transport.calls
    .filter((call) => call.path === "listSessions")
    .at(-1)?.args as { query?: { cursor?: string } } | undefined;
  expect(lastRead).toBeDefined();
  expect(lastRead?.query?.cursor).toBeUndefined();
  expect(region("Devices").textContent).not.toContain("Old laptop");
  expect(region("Devices").textContent).not.toContain("Could not load devices");
});
