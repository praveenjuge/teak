import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });

// What AuthKit's refresh gives: a new token, or none once it gave up.
let refreshed: string | undefined = "token_new";
let loadToken = () => Promise.resolve("token_old");
mock.module("@workos/authkit-tanstack-react-start/client", () => ({
  AuthKitProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({ user: { id: "user_A" }, loading: false }),
  useAccessToken: () => ({
    getAccessToken: () => loadToken(),
    refresh: () => Promise.resolve(refreshed),
  }),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { callV1 } = await import("@/lib/appApi");
const { default: AppDataProvider, useAppAuth } = await import(
  "../AppDataProvider"
);

const realFetch = globalThis.fetch;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  import.meta.env.VITE_PUBLIC_API_URL = "https://backend.example";
});
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  globalThis.fetch = realFetch;
  refreshed = "token_new";
  loadToken = () => Promise.resolve("token_old");
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const unauthorized = () =>
  Promise.resolve(
    Response.json(
      { code: "UNAUTHENTICATED", error: "Not signed in" },
      { status: 401 }
    )
  );

async function mountAuthState(initialToken?: string) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <AppDataProvider initialToken={initialToken}>
        <AuthState />
      </AppDataProvider>
    )
  );
  return container;
}

function AuthState() {
  const { isAuthenticated, isLoading } = useAppAuth();
  return (
    <p>
      {isAuthenticated ? "signed in" : "signed out"}
      {isLoading ? ", loading" : ""}
    </p>
  );
}

test("the signed-in page can load its first reads while AuthKit is still starting", async () => {
  loadToken = () => new Promise(() => undefined);
  const tokens: (string | null)[] = [];
  globalThis.fetch = mock((_url: unknown, init?: RequestInit) => {
    tokens.push(new Headers(init?.headers).get("Authorization"));
    return Promise.resolve(
      Response.json({
        data: { id: "user_A", email: "user@example.org", locale: "en" },
      })
    );
  }) as unknown as typeof fetch;

  const shown = await mountAuthState("page_token");
  expect(shown.textContent).toBe("signed in");
  await callV1("getMe", {});
  await callV1("getMe", {});
  expect(tokens).toEqual(["Bearer page_token", "Bearer page_token"]);
});

test("a session the backend refuses even with a fresh token reads as signed out, not loading", async () => {
  const tokens: (string | null)[] = [];
  globalThis.fetch = mock((_url: unknown, init?: RequestInit) => {
    const header = new Headers(init?.headers).get("Authorization");
    tokens.push(header);
    return Promise.resolve(
      Response.json(
        { code: "UNAUTHENTICATED", error: "Not signed in" },
        { status: 401 }
      )
    );
  }) as unknown as typeof fetch;

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <AppDataProvider>
        <AuthState />
      </AppDataProvider>
    )
  );
  expect(container.textContent).toBe("signed in");

  await act(async () => {
    await callV1("getMe", {}).catch(() => undefined);
  });
  // It asked again with a fresh token before giving up.
  expect(tokens).toEqual(["Bearer token_old", "Bearer token_new"]);
  expect(container.textContent).toBe("signed out");
});

test("a session AuthKit can no longer refresh reads as signed out", async () => {
  refreshed = undefined;
  globalThis.fetch = mock(unauthorized) as unknown as typeof fetch;
  const shown = await mountAuthState();
  expect(shown.textContent).toBe("signed in");
  await act(async () => {
    await callV1("getMe", {}).catch(() => undefined);
  });
  expect(shown.textContent).toBe("signed out");
});
