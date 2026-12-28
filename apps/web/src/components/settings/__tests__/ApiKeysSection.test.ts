import { afterAll, afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const { act, openPage, renderHtml, draw } = await import(
  "@/__tests__/helpers/page"
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { accountQueries } = await import("@/lib/queries/account");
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
let root: Page | undefined;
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
      return Effect.succeed({ id, key: secretOf(id) });
    }
    if (path === "revokeAllApiKeys") {
      show([]);
      return Effect.succeed({ hasMore: false, revokedCount: 1 });
    }
    show(rest);
    return Effect.succeed(null);
  });
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      transport.reset();
      document.body.replaceChildren();
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const view = draw(ApiKeysSection, {});

/** The server's HTML for `items`, then the live page over it. */
const open = Effect.fnUntraced(function* (...items: typeof keys) {
  keys = items;
  transport.seed("listApiKeys", { items });
  transport.client.setQueryData(accountQueries.apiKeys().queryKey, { items });
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  const html = container.textContent;
  yield* act(() => {
    root = openPage(container, transport.client, view);
  });
  yield* act(transport.settle);
  return html;
});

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
  act(() =>
    Effect.gen(function* () {
      buttonNamed(name, within).click();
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
const revealed = () =>
  [...document.querySelectorAll<HTMLInputElement>("input[readonly]")].map(
    ({ value }) => value
  );
const written = () => transport.calls.map(({ path, args }) => [path, args]);

it.live("the server lists the keys and leaves their dates to the browser", () =>
  Effect.gen(function* () {
    const html = yield* open(listed("a", "Notes"));
    expect(html).toContain("Notes");
    expect(html).not.toContain("Oct 22, 2026");
    expect(container.textContent).toContain("Oct 22, 2026");
    expect(
      buttonNamed(
        "Revoke Notes, teakapi_secret_live_a_••••••••, created Oct 22, 2026"
      )
    ).toBeDefined();
  })
);

it.live("without a key it says so and offers no Revoke all", () =>
  Effect.gen(function* () {
    yield* open();
    expect(container.querySelector("ul")).toBeNull();
    expect(() => buttonNamed("Revoke all keys")).toThrow();
    expect(buttonNamed("Create key").disabled).toBe(false);
  })
);

it.live(
  "Enter creates the trimmed name after composition, and the one-time value stays out of HTML",
  () =>
    Effect.gen(function* () {
      yield* open();
      const input = container.querySelector<HTMLInputElement>("#api-key-name");
      if (!input) {
        throw new Error("No API key name input");
      }
      yield* act(() => {
        input.value = "  Notes  ";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const press = (isComposing: boolean) =>
        act(() =>
          Effect.gen(function* () {
            input.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Enter",
                isComposing,
                bubbles: true,
                cancelable: true,
              })
            );
            yield* transport.settle();
          })
        );
      yield* press(true);
      expect(transport.calls).toEqual([]);
      yield* press(false);
      expect(written()).toEqual([
        ["createApiKey", { body: { name: "Notes" } }],
      ]);
      expect(input.value).toBe("");
      expect(buttonNamed(/^Revoke Notes,/)).toBeDefined();
      expect(revealed()).toEqual([secretOf("new1")]);
      expect(document.body.innerHTML).not.toContain(secretOf("new1"));
      const field = document.querySelector<HTMLInputElement>("input[readonly]");
      yield* act(() =>
        Effect.gen(function* () {
          field?.focus();
          yield* transport.settle();
        })
      );
      expect(field?.selectionStart).toBe(0);
      expect(field?.selectionEnd).toBe(secretOf("new1").length);
    })
);

it.live("Copy copies the new key and says so", () =>
  Effect.gen(function* () {
    yield* open();
    yield* click("Create key");
    yield* click("Copy");
    expect(copied).toHaveBeenCalledWith(secretOf("new1"));
    expect(container.querySelector('p[role="status"]')?.textContent).toBe(
      "API key copied."
    );
  })
);

it.live("revoking one key keeps another new key's one-time reveal", () =>
  Effect.gen(function* () {
    yield* open();
    yield* click("Create key");
    yield* click("Create key");
    expect(revealed()).toEqual([secretOf("new2"), secretOf("new1")]);
    yield* click(/^Revoke teakapi_secret_live_new1_/);
    yield* click("Revoke key", dialog());
    expect(written().at(-1)).toEqual([
      "revokeApiKey",
      { params: { keyId: "new1" } },
    ]);
    expect(revealed()).toEqual([secretOf("new2")]);
  })
);

it.live("regenerating a key replaces only that key's reveal", () =>
  Effect.gen(function* () {
    yield* open();
    yield* click("Create key");
    yield* click("Create key");
    yield* click(/^Regenerate teakapi_secret_live_new1_/);
    yield* click("Regenerate key", dialog());
    expect(revealed()).toEqual([secretOf("new3"), secretOf("new2")]);
  })
);

it.live("revoke asks first, and Cancel keeps the key", () =>
  Effect.gen(function* () {
    yield* open(listed("a"));
    yield* click(/^Revoke teakapi_secret_live_a_/);
    expect(dialog().textContent).toContain("Revoke this API key?");
    yield* click("Cancel", dialog());
    expect(transport.calls).toEqual([]);
    expect(buttonNamed(/^Revoke teakapi_secret_live_a_/)).toBeDefined();
  })
);

it.live(
  "a revoked key's focus goes to the row in its place, then to Create",
  () =>
    Effect.gen(function* () {
      yield* open(listed("a"), listed("b"), listed("c"));
      const revoke = Effect.fnUntraced(function* (id: string) {
        yield* click(new RegExp(`^Revoke teakapi_secret_live_${id}_`));
        yield* click("Revoke key", dialog());
      });
      yield* revoke("b");
      expect(document.activeElement).toBe(
        buttonNamed(/^Revoke teakapi_secret_live_c_/)
      );
      yield* revoke("c");
      expect(document.activeElement).toBe(
        buttonNamed(/^Revoke teakapi_secret_live_a_/)
      );
      yield* revoke("a");
      expect(document.activeElement).toBe(buttonNamed("Create key"));
    })
);

it.live("Revoke all keys asks first and names what it breaks", () =>
  Effect.gen(function* () {
    yield* open();
    yield* click("Create key");
    yield* click("Revoke all keys");
    expect(transport.calls).toHaveLength(1);
    expect(dialog().textContent).toContain("Revoke all API keys?");
    yield* click("Revoke all keys", dialog());
    expect(written().at(-1)).toEqual(["revokeAllApiKeys", {}]);
    expect(revealed()).toEqual([]);
  })
);

it.live("a refused write says so and keeps the key", () =>
  Effect.gen(function* () {
    yield* open(listed("a"));
    transport.onCall(() => Effect.fail(new Error("Fixture outage")));
    yield* click(/^Revoke teakapi_secret_live_a_/);
    yield* click("Revoke key", dialog());
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(buttonNamed(/^Revoke teakapi_secret_live_a_/).disabled).toBe(false);
  })
);
