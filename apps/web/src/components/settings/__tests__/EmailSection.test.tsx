import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { loadMessages } = await import("@teak/i18n");
const { localeAtom } = await import("@/lib/localeAtom");
const { accountQueries } = await import("@/lib/queries/account");
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { EmailSection } = await import("../EmailSection");

const ADDRESS = "save@in.teakvault.com";
const on = {
  address: ADDRESS,
  enabled: true,
  lastReceivedAt: null as number | null,
  sender: "ada@example.com",
  senderVerified: true,
};
const off = { ...on, enabled: false };
const view = (
  <transport.Provider>
    <EffectView component={EmailSection} props={{}} />
  </transport.Provider>
);

let root: Root | undefined;
let container: HTMLElement;
let copied: ReturnType<typeof mock>;

beforeEach(() => {
  copied = mock(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copied },
  });
});
afterEach(async () => {
  await act(() => root?.unmount());
  transport.reset();
  document.body.replaceChildren();
});
afterAll(() => GlobalRegistrator.unregister());

/** The server's HTML for `state`, then the live page over it. */
const open = async (state: typeof on | null | undefined) => {
  if (state !== undefined) {
    transport.seed("getEmailSaving", state);
    transport.client.setQueryData(accountQueries.emailSaving().queryKey, state);
  }
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(view);
  const html = container.textContent;
  await act(() => {
    root = hydrateRoot(container, view);
  });
  await act(transport.settle);
  return html;
};
const emailSwitch = () => {
  const found = container.querySelector<HTMLButtonElement>('[role="switch"]');
  if (!found) {
    throw new Error("No Save by email switch");
  }
  return found;
};
const click = (element: HTMLElement) =>
  act(async () => {
    element.click();
    await transport.settle();
  });

test("the server renders what the store holds, and the page keeps it", async () => {
  const html = await open({ ...on, lastReceivedAt: Date.now() - 180_000 });
  expect(html).toContain(ADDRESS);
  // The server's clock isn't the browser's, so it leaves relative time out.
  expect(html).not.toContain("3 minutes ago");
  expect(container.textContent).toContain("3 minutes ago");
  expect(emailSwitch().getAttribute("aria-checked")).toBe("true");
});

test("loads the setting itself when nothing did", async () => {
  await open(undefined);
  expect(container.querySelector('[role="switch"]')).toBeNull();
  await act(() => transport.reply("getEmailSaving", off));
  expect(emailSwitch().getAttribute("aria-label")).toBe("Save by email");
  expect(emailSwitch().getAttribute("aria-checked")).toBe("false");
});

test("the switch turns it on once, however often it's clicked", async () => {
  let finish: () => void = () => undefined;
  transport.onCall(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(on);
      })
  );
  await open(off);
  expect(container.textContent).not.toContain(ADDRESS);
  await click(emailSwitch());
  await click(emailSwitch());
  expect(transport.calls).toEqual([
    {
      kind: "mutation",
      path: "setEmailSaving",
      args: { body: { enabled: true } },
    },
  ]);
  expect(emailSwitch().disabled).toBe(true);
  transport.seed("getEmailSaving", on);
  await act(async () => {
    finish();
    await transport.settle();
  });
  expect(emailSwitch().disabled).toBe(false);
  expect(container.textContent).toContain(ADDRESS);
});

test("a write carries on after its page closes", async () => {
  let finish: () => void = () => undefined;
  transport.onCall(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(on);
      })
  );
  await open(off);
  await click(emailSwitch());
  const settled: unknown[] = [];
  const stop = transport.client.subscribe((event) => {
    if (event.type === "mutationSettled") {
      settled.push(event.failed);
    }
  });
  await act(() => root?.unmount());
  finish();
  await transport.settle();
  stop();
  expect(settled).toEqual([undefined]);
});

test("a refused change says so and can be tried again", async () => {
  transport.onCall(() => Promise.reject(new Error("Fixture outage")));
  await open(off);
  await click(emailSwitch());
  expect(container.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  expect(emailSwitch().disabled).toBe(false);
});

test("off with an unverified sign-in email: says to verify it, and the switch is disabled", async () => {
  await open({ ...off, senderVerified: false });
  expect(container.textContent).toContain(
    "Verify your sign-in email, ada@example.com, to turn this on."
  );
  expect(emailSwitch().disabled).toBe(true);
  await click(emailSwitch());
  expect(transport.calls).toEqual([]);
});

test("on with an unverified sign-in email: says mail isn't saved, and the switch still turns it off", async () => {
  await open({ ...on, senderVerified: false });
  expect(container.textContent).toContain(
    "Mail isn't saved until you verify your sign-in email, ada@example.com."
  );
  expect(container.textContent).not.toContain("Send from");
  await click(emailSwitch());
  expect(transport.calls[0]?.args).toEqual({ body: { enabled: false } });
});

test("Copy copies the address", async () => {
  await open(on);
  const button = container.querySelector<HTMLButtonElement>(
    '[aria-label="Copy address"], [data-slot="button"]'
  );
  await click(button as HTMLButtonElement);
  expect(copied).toHaveBeenCalledWith(ADDRESS);
});

test("a language change re-renders it in that language", async () => {
  await open(on);
  const messages = await loadMessages("de");
  await act(() =>
    transport.client.registry.set(localeAtom, { locale: "de", messages })
  );
  expect(emailSwitch().getAttribute("aria-label")).toBe("Per E-Mail speichern");
  await act(() =>
    transport.client.registry.set(localeAtom, { locale: "en", messages: {} })
  );
});
