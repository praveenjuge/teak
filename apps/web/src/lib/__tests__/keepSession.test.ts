import { afterAll, afterEach, beforeAll, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import type { Page } from "@/__tests__/helpers/page";
import type { AppStore } from "@/lib/appStore/store";

GlobalRegistrator.register({ url: "http://localhost:3000/" });

// What the Worker's renewal gives: a new token, or none once the session is
// over.
let refreshed: string | null = "token_new";

const { act, draw, openPage } = await import("@/__tests__/helpers/page");
const { appCall } = await import("@/lib/appApi");
const { makeAppStore } = await import("@/lib/appQueryClient");
const { keepSession } = await import("../accessToken");
const { NO_SESSION, sessionAtom } = await import("../sessionAtom");

const session = { sessionId: "session_A", userId: "user_A" };
const keeping = keepSession({ ...session, pageToken: "token_page" });

const realFetch = globalThis.fetch;
let root: Page | undefined;
let container: HTMLDivElement | undefined;

beforeAll(() => {
  import.meta.env.VITE_PUBLIC_API_URL = "https://backend.example";
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      container?.remove();
      globalThis.fetch = realFetch;
      refreshed = "token_new";
    })
  )
);
afterAll(() =>
  Effect.runPromise(Effect.promise(() => GlobalRegistrator.unregister()))
);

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

let store: AppStore;
const mountSession = Effect.fnUntraced(function* () {
  container = document.createElement("div");
  document.body.append(container);
  store = yield* makeAppStore({ retry: false });
  store.registry.set(sessionAtom, {
    ...NO_SESSION,
    ...session,
    phase: "checking",
  });
  root = openPage(container, store);
  store.registry.set(sessionAtom, {
    ...NO_SESSION,
    ...session,
    phase: "checking",
  });
  yield* act(() => {
    root?.run(keeping);
    root?.show(draw(Phase, {}));
  });
  return container;
});

const Session = UiAtom.share(sessionAtom, { name: "Session" });
const Phase = Html.component({
  name: "Phase",
  model: Schema.Null,
  message: Schema.Never,
  reads: { session: Session },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => h.p.children(h.reads.session.phase),
});

const read = () => act(() => Effect.ignore(appCall("getMe", {})));

it.live(
  "the signed-in page's first reads use the token it was rendered with",
  () =>
    Effect.gen(function* () {
      network(() =>
        Response.json({
          data: { id: "user_A", email: "user@example.org", locale: "en" },
        })
      );
      const shown = yield* mountSession();
      expect(shown.textContent).toBe("ready");
      yield* read();
      yield* read();
      expect(tokens).toEqual(["Bearer token_page", "Bearer token_page"]);
    })
);

it.live(
  "a session the backend refuses even with a fresh token reads as ended",
  () =>
    Effect.gen(function* () {
      network(unauthorized);
      const shown = yield* mountSession();
      expect(shown.textContent).toBe("ready");
      yield* read();
      expect(tokens).toEqual(["Bearer token_page", "Bearer token_new"]);
      expect(shown.textContent).toBe("ended");
    })
);

const tokenOf = (sub: string) =>
  `e30.${Buffer.from(JSON.stringify({ exp: 4_000_000_000, sub })).toString("base64url")}.sig`;

it.live("a renewed token of someone else's is never used", () =>
  Effect.gen(function* () {
    refreshed = tokenOf("user_B");
    network(unauthorized);
    yield* mountSession();
    yield* read();
    expect(tokens).not.toContain(`Bearer ${refreshed}`);
    // The gate loads the page again for the person it's now signed in as.
    expect(store.registry.get(sessionAtom).userId).toBe("user_B");
  })
);

it.live("a renewed token of the same person's is used", () =>
  Effect.gen(function* () {
    refreshed = tokenOf("user_A");
    network(unauthorized);
    yield* mountSession();
    yield* read();
    expect(tokens).toEqual(["Bearer token_page", `Bearer ${refreshed}`]);
  })
);

it.live("a session that can no longer be renewed reads as ended", () =>
  Effect.gen(function* () {
    refreshed = null;
    network(unauthorized);
    const shown = yield* mountSession();
    expect(shown.textContent).toBe("ready");
    yield* read();
    expect(shown.textContent).toBe("ended");
  })
);
