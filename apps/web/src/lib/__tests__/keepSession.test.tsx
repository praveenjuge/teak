import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });

// What the Worker's renewal gives: a new token, or none once the session is
// over.
let refreshed: string | null = "token_new";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { callV1 } = await import("@/lib/appApi");
const { AppStoreProvider } = await import("@/__tests__/helpers/appStoreReact");
const { Running } = await import("@/__tests__/helpers/Running");
const { makeAppStore } = await import("@/lib/appQueryClient");
const { keepSession } = await import("../accessToken");
const { NO_SESSION, sessionAtom } = await import("../sessionAtom");
const { useAtomValue } = await import("@effect/atom-react");

const session = { sessionId: "session_A", userId: "user_A" };
const keeping = keepSession({ ...session, pageToken: "token_page" });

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
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const tokens: (string | null)[] = [];

/** Answers renewals, and `/v1` reads with `answer`. */
const network = (answer: () => Response) => {
  tokens.length = 0;
  globalThis.fetch = mock((input: unknown, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/app/session/token")) {
      return Promise.resolve(Response.json({ token: refreshed }));
    }
    tokens.push(new Headers(init?.headers).get("Authorization"));
    return Promise.resolve(answer());
  }) as unknown as typeof fetch;
};

const unauthorized = () =>
  Response.json(
    { code: "UNAUTHENTICATED", error: "Not signed in" },
    { status: 401 }
  );

async function mountSession() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const store = makeAppStore({ retry: false });
  store.registry.set(sessionAtom, {
    ...NO_SESSION,
    ...session,
    phase: "checking",
  });
  await act(() =>
    root?.render(
      <AppStoreProvider store={store}>
        <Running effect={keeping}>
          <Phase />
        </Running>
      </AppStoreProvider>
    )
  );
  return container;
}

function Phase() {
  return <p>{useAtomValue(sessionAtom).phase}</p>;
}

const read = () =>
  act(async () => {
    await callV1("getMe", {}).catch(() => undefined);
  });

test("the signed-in page's first reads use the token it was rendered with", async () => {
  network(() =>
    Response.json({
      data: { id: "user_A", email: "user@example.org", locale: "en" },
    })
  );
  const shown = await mountSession();
  expect(shown.textContent).toBe("ready");
  await read();
  await read();
  expect(tokens).toEqual(["Bearer token_page", "Bearer token_page"]);
});

test("a session the backend refuses even with a fresh token reads as ended", async () => {
  network(unauthorized);
  const shown = await mountSession();
  expect(shown.textContent).toBe("ready");
  await read();
  expect(tokens).toEqual(["Bearer token_page", "Bearer token_new"]);
  expect(shown.textContent).toBe("ended");
});

test("a session that can no longer be renewed reads as ended", async () => {
  refreshed = null;
  network(unauthorized);
  const shown = await mountSession();
  expect(shown.textContent).toBe("ready");
  await read();
  expect(shown.textContent).toBe("ended");
});
