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
const { accountQueries } = await import("@/lib/queries/account");
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { ApiKeysSection } = await import("../ApiKeysSection");

const listed = (id: string, name = "Default API key") => ({
  createdAt: Date.UTC(2026, 9, 22, 12),
  id,
  maskedKey: `teakapi_secret_live_${id}_••••••••`,
  name,
  status: "active",
});
const secretOf = (id: string) => `teakapi_secret_live_${id}_secret`;

let keys: ReturnType<typeof listed>[] = [];
let root: Root | undefined;
let container: HTMLElement;
let copied: ReturnType<typeof mock>;

beforeEach(() => {
  copied = mock(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copied },
  });
  // The API: each write changes the list the next read answers with.
  let made = 0;
  const show = (next: typeof keys) => {
    keys = next;
    transport.seed("listApiKeys", { items: keys });
  };
  transport.onCall(({ path, args }) => {
    const { body, params } = args as {
      body?: { name: string };
      params?: { keyId: string };
    };
    const rest = keys.filter((key) => key.id !== params?.keyId);
    if (path === "createApiKey" || path === "rotateApiKey") {
      made += 1;
      const id = `new${made}`;
      show([listed(id, body?.name), ...rest]);
      return Promise.resolve({ id, key: secretOf(id) });
    }
    if (path === "revokeAllApiKeys") {
      show([]);
      return Promise.resolve({ hasMore: false, revokedCount: 1 });
    }
    show(rest);
    return Promise.resolve(null);
  });
});
afterEach(async () => {
  await act(() => root?.unmount());
  transport.reset();
  document.body.replaceChildren();
});
afterAll(() => GlobalRegistrator.unregister());

const view = (
  <transport.Provider>
    <EffectView component={ApiKeysSection} props={{}} />
  </transport.Provider>
);

/** The server's HTML for `items`, then the live page over it. */
const open = async (...items: typeof keys) => {
  keys = items;
  transport.seed("listApiKeys", { items });
  transport.client.setQueryData(accountQueries.apiKeys().queryKey, { items });
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(view);
  const html = container.textContent;
  await act(() => {
    root = hydrateRoot(container, view);
  });
  await act(transport.settle);
  return html;
};

const buttonNamed = (name: string | RegExp, within: ParentNode = document) => {
  const match = [...within.querySelectorAll("button")].find((button) => {
    const label = (
      button.getAttribute("aria-label") ?? button.textContent
    )?.trim();
    return typeof name === "string" ? label === name : name.test(label ?? "");
  });
  if (!match) {
    throw new Error(`No button named ${name}`);
  }
  return match;
};
const click = (name: string | RegExp, within?: ParentNode) =>
  act(async () => {
    buttonNamed(name, within).click();
    await transport.settle();
  });
const dialog = () => {
  const found = document.querySelector('[role="alertdialog"]');
  if (!found) {
    throw new Error("No confirmation");
  }
  return found;
};
const revealed = () =>
  [...document.querySelectorAll<HTMLInputElement>("input[readonly]")].map(
    ({ value }) => value
  );
const written = () => transport.calls.map(({ path, args }) => [path, args]);

test("the server lists the keys and leaves their dates to the browser", async () => {
  const html = await open(listed("a", "Notes"));
  expect(html).toContain("Notes");
  expect(html).not.toContain("Oct 22, 2026");
  expect(container.textContent).toContain("Oct 22, 2026");
  expect(
    buttonNamed(
      "Revoke Notes, teakapi_secret_live_a_••••••••, created Oct 22, 2026"
    )
  ).toBeDefined();
});

test("without a key it says so and offers no Revoke all", async () => {
  await open();
  expect(container.querySelector("ul")).toBeNull();
  expect(() => buttonNamed("Revoke all keys")).toThrow();
  expect(buttonNamed("Create key").disabled).toBe(false);
});

test("Enter creates the trimmed name after composition, and the one-time value stays out of HTML", async () => {
  await open();
  const input = container.querySelector<HTMLInputElement>("#api-key-name");
  if (!input) {
    throw new Error("No API key name input");
  }
  await act(() => {
    input.value = "  Notes  ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const press = (isComposing: boolean) =>
    act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          isComposing,
          bubbles: true,
          cancelable: true,
        })
      );
      await transport.settle();
    });
  await press(true);
  expect(transport.calls).toEqual([]);
  await press(false);
  expect(written()).toEqual([["createApiKey", { body: { name: "Notes" } }]]);
  expect(input.value).toBe("");
  expect(buttonNamed(/^Revoke Notes,/)).toBeDefined();
  expect(revealed()).toEqual([secretOf("new1")]);
  expect(document.body.innerHTML).not.toContain(secretOf("new1"));
  const field = document.querySelector<HTMLInputElement>("input[readonly]");
  await act(async () => {
    field?.focus();
    await transport.settle();
  });
  expect(field?.selectionStart).toBe(0);
  expect(field?.selectionEnd).toBe(secretOf("new1").length);
});

test("Copy copies the new key and says so", async () => {
  await open();
  await click("Create key");
  await click("Copy");
  expect(copied).toHaveBeenCalledWith(secretOf("new1"));
  expect(container.querySelector('p[role="status"]')?.textContent).toBe(
    "API key copied."
  );
});

test("revoking one key keeps another new key's one-time reveal", async () => {
  await open();
  await click("Create key");
  await click("Create key");
  expect(revealed()).toEqual([secretOf("new2"), secretOf("new1")]);
  await click(/^Revoke teakapi_secret_live_new1_/);
  await click("Revoke key", dialog());
  expect(written().at(-1)).toEqual([
    "revokeApiKey",
    { params: { keyId: "new1" } },
  ]);
  expect(revealed()).toEqual([secretOf("new2")]);
});

test("regenerating a key replaces only that key's reveal", async () => {
  await open();
  await click("Create key");
  await click("Create key");
  await click(/^Regenerate teakapi_secret_live_new1_/);
  await click("Regenerate key", dialog());
  expect(revealed()).toEqual([secretOf("new3"), secretOf("new2")]);
});

test("revoke asks first, and Cancel keeps the key", async () => {
  await open(listed("a"));
  await click(/^Revoke teakapi_secret_live_a_/);
  expect(dialog().textContent).toContain("Revoke this API key?");
  await click("Cancel", dialog());
  expect(transport.calls).toEqual([]);
  expect(buttonNamed(/^Revoke teakapi_secret_live_a_/)).toBeDefined();
});

test("a revoked key's focus goes to the row in its place, then to Create", async () => {
  await open(listed("a"), listed("b"), listed("c"));
  const revoke = async (id: string) => {
    await click(new RegExp(`^Revoke teakapi_secret_live_${id}_`));
    await click("Revoke key", dialog());
  };
  await revoke("b");
  expect(document.activeElement).toBe(
    buttonNamed(/^Revoke teakapi_secret_live_c_/)
  );
  await revoke("c");
  expect(document.activeElement).toBe(
    buttonNamed(/^Revoke teakapi_secret_live_a_/)
  );
  await revoke("a");
  expect(document.activeElement).toBe(buttonNamed("Create key"));
});

test("Revoke all keys asks first and names what it breaks", async () => {
  await open();
  await click("Create key");
  await click("Revoke all keys");
  expect(transport.calls).toHaveLength(1);
  expect(dialog().textContent).toContain("Revoke all API keys?");
  await click("Revoke all keys", dialog());
  expect(written().at(-1)).toEqual(["revokeAllApiKeys", {}]);
  expect(revealed()).toEqual([]);
});

test("a refused write says so and keeps the key", async () => {
  await open(listed("a"));
  transport.onCall(() => Promise.reject(new Error("Fixture outage")));
  await click(/^Revoke teakapi_secret_live_a_/);
  await click("Revoke key", dialog());
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(buttonNamed(/^Revoke teakapi_secret_live_a_/).disabled).toBe(false);
});
