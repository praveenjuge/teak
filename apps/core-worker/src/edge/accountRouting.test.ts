import { beforeEach, describe, expect, test } from "bun:test";
import {
  ACCOUNT_ROUTE_CACHE_MS,
  type AccountBackend,
  type AccountRoute,
  type AccountRouteKey,
  type AccountRouterService,
  sha256Hex,
} from "@teak/files-protocol";
import { clearAccountRoutes, routeAccount } from "./accountRouteCache";
import { accountRouteKey } from "./accountRouting";
import { type ApiProxyEnv, handleApiProxyRequest } from "./apiProxy";
import { polarEventOwner } from "./polarRouting";

// The edge's half of the routing table: which backend a request's account
// is on, and what the proxy does about it.

const WORKOS_USER = "user_01TEAKMOVED";
const TEAK_USER = "teak_moved";

/** An AuthKit-shaped token whose payload names `sub`. */
const tokenFor = (sub: string) =>
  `eyJhbGciOiJSUzI1NiJ9.${btoa(JSON.stringify({ sub })).replace(/[=]+$/u, "")}.sig`;

const fakeRouter = (answer: (key: AccountRouteKey) => AccountRoute) => {
  const keys: AccountRouteKey[] = [];
  const forwarded: {
    body: string;
    method: string;
    url: string;
    auth: string | null;
  }[] = [];
  const router: AccountRouterService = {
    fetch: async (request: Request) => {
      forwarded.push({
        auth: request.headers.get("authorization"),
        body: await request.text(),
        method: request.method,
        url: request.url,
      });
      return Response.json({ from: "teak-api" });
    },
    route: (key) => {
      keys.push(key);
      return Promise.resolve(answer(key));
    },
  };
  return { forwarded, keys, router };
};

const on = (backend: AccountBackend): AccountRoute => ({
  backend,
  known: true,
  teakUserId: TEAK_USER,
});

beforeEach(() => clearAccountRoutes());

describe("accountRouteKey", () => {
  test("trusts the owner the edge resolved", async () => {
    const request = new Request("https://teakvault.com/api/v1/cards");
    expect(
      await accountRouteKey(request, "/v1/cards", {
        key: `user:${TEAK_USER}`,
      } as never)
    ).toEqual({ teakUserId: TEAK_USER });
    expect(
      await accountRouteKey(request, "/mcp", {
        key: `workos:${WORKOS_USER}`,
      } as never)
    ).toEqual({ workosUserId: WORKOS_USER });
  });

  test("reads an API key by its hash and a session by its subject", async () => {
    const key = `teakapi_secret_live_abcd1234_${"f".repeat(64)}`;
    const withKey = new Request("https://teakvault.com/api/v1/cards", {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(await accountRouteKey(withKey, "/v1/cards", undefined)).toEqual({
      apiKeyHash: await sha256Hex(key),
    });
    const withSession = new Request(
      "https://teakvault.com/api/app/cards/getCards",
      {
        headers: { authorization: `Bearer ${tokenFor(WORKOS_USER)}` },
        method: "POST",
      }
    );
    expect(
      await accountRouteKey(withSession, "/app/cards/getCards", undefined)
    ).toEqual({ workosUserId: WORKOS_USER });
    expect(
      await accountRouteKey(
        new Request("https://teakvault.com/api/v1/health"),
        "/v1/health",
        undefined
      )
    ).toEqual({ none: true });
  });
});

describe("routeAccount", () => {
  test("stays on Convex without a router", async () => {
    expect(await routeAccount({}, { teakUserId: TEAK_USER })).toBeNull();
  });

  test("keeps an answer for the cache window, then asks again", async () => {
    let backend: AccountBackend = "convex";
    const { keys, router } = fakeRouter(() => on(backend));
    const env = { TEAK_API_EDGE: router };
    const key = { teakUserId: TEAK_USER };
    expect((await routeAccount(env, key, 0))?.backend).toBe("convex");
    backend = "cloudflare";
    expect(
      (await routeAccount(env, key, ACCOUNT_ROUTE_CACHE_MS - 1))?.backend
    ).toBe("convex");
    expect(
      (await routeAccount(env, key, ACCOUNT_ROUTE_CACHE_MS))?.backend
    ).toBe("cloudflare");
    expect(keys).toHaveLength(2);
  });

  test("a failed lookup answers the last backend, else Convex", async () => {
    const answers: Promise<AccountRoute>[] = [
      Promise.resolve(on("cloudflare")),
    ];
    const router: AccountRouterService = {
      fetch: () => Promise.reject(new Error("unused")),
      route: () => answers.shift() ?? Promise.reject(new Error("D1 down")),
    };
    const env = { TEAK_API_EDGE: router };
    expect(
      (await routeAccount(env, { teakUserId: "teak_new" }, 0))?.backend
    ).toBe("cloudflare");
    expect(
      (
        await routeAccount(
          env,
          { teakUserId: "teak_new" },
          ACCOUNT_ROUTE_CACHE_MS
        )
      )?.backend
    ).toBe("cloudflare");
    expect(
      (await routeAccount(env, { teakUserId: "teak_other" }, 0))?.backend
    ).toBe("convex");
  });
});

describe("polarEventOwner", () => {
  const event = (body: unknown) =>
    new Request("https://teakvault.com/api/polar/events", {
      body: JSON.stringify(body),
      method: "POST",
    });

  test("names the account a subscription's or a customer's event is about", async () => {
    expect(
      await polarEventOwner(
        event({
          type: "subscription.updated",
          data: { customer: { metadata: { userId: TEAK_USER } } },
        })
      )
    ).toBe(TEAK_USER);
    expect(
      await polarEventOwner(
        event({ type: "customer.updated", data: { external_id: TEAK_USER } })
      )
    ).toBe(TEAK_USER);
    expect(
      await polarEventOwner(
        event({ type: "product.updated", data: { id: "p" } })
      )
    ).toBeNull();
    expect(
      await polarEventOwner(
        new Request("https://teakvault.com/api/polar/events", {
          body: "not json",
          method: "POST",
        })
      )
    ).toBeNull();
  });
});

describe("the proxy, by the account's backend", () => {
  const ENV: ApiProxyEnv = {
    API_PUBLIC_HOST: "teakvault.com",
    API_UPSTREAM_ORIGIN: "https://upstream.example.convex.site",
  };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
  const convex = () => {
    const calls: string[] = [];
    const fetcher = ((input: string) => {
      calls.push(String(input));
      return Promise.resolve(Response.json({ from: "convex" }));
    }) as typeof fetch;
    return { calls, fetcher };
  };
  const appRequest = (fn: string) =>
    new Request(`https://teakvault.com/api/app/${fn}`, {
      body: "{}",
      headers: { authorization: `Bearer ${tokenFor(WORKOS_USER)}` },
      method: "POST",
    });

  test("an account on teak-api is served there, with no shadow", async () => {
    const teakApi = fakeRouter(() => on("cloudflare"));
    const shadowed: string[] = [];
    const upstream = convex();
    const response = await handleApiProxyRequest(
      appRequest("cards/getCards"),
      {
        ...ENV,
        TEAK_API: {
          noteWrite: async () => void shadowed.push("write"),
          shadowRead: async () => void shadowed.push("read"),
        },
        TEAK_API_EDGE: teakApi.router,
        TEAK_API_SHADOW_TEAK_USER_ID: TEAK_USER,
        TEAK_API_SHADOW_WORKOS_USER_ID: WORKOS_USER,
      },
      ctx,
      { fetcher: upstream.fetcher }
    );
    await Promise.all(pending.splice(0));
    expect(await response?.json()).toEqual({ from: "teak-api" });
    expect(teakApi.keys).toEqual([{ workosUserId: WORKOS_USER }]);
    expect(teakApi.forwarded).toEqual([
      {
        auth: `Bearer ${tokenFor(WORKOS_USER)}`,
        body: "{}",
        method: "POST",
        url: "https://teak-api.internal/app/cards/getCards",
      },
    ]);
    expect(upstream.calls).toEqual([]);
    expect(shadowed).toEqual([]);
  });

  test("a moving account's reads and writes both wait", async () => {
    const teakApi = fakeRouter(() => on("moving"));
    const env = { ...ENV, TEAK_API_EDGE: teakApi.router };
    for (const name of ["cards/createCard", "cards/getCards"]) {
      const upstream = convex();
      const refused = await handleApiProxyRequest(appRequest(name), env, ctx, {
        fetcher: upstream.fetcher,
      });
      expect(refused?.status).toBe(503);
      expect(refused?.headers.get("Retry-After")).toBe("5");
      expect(upstream.calls).toEqual([]);
    }
    expect(teakApi.forwarded).toEqual([]);
  });

  test("a Polar event goes to its account's backend, or to both", async () => {
    const teakApi = fakeRouter((key) =>
      "teakUserId" in key && key.teakUserId === TEAK_USER
        ? on("cloudflare")
        : on("convex")
    );
    const env = { ...ENV, TEAK_API_EDGE: teakApi.router };
    const polar = (body: unknown) =>
      new Request("https://teakvault.com/api/polar/events", {
        body: JSON.stringify(body),
        method: "POST",
      });

    const owned = convex();
    await handleApiProxyRequest(
      polar({
        type: "order.paid",
        data: { customer: { external_id: TEAK_USER } },
      }),
      env,
      ctx,
      { fetcher: owned.fetcher }
    );
    expect(teakApi.keys).toEqual([{ teakUserId: TEAK_USER }]);
    expect(teakApi.forwarded.map((f) => f.url)).toEqual([
      "https://teak-api.internal/polar/events",
    ]);
    expect(owned.calls).toEqual([]);

    teakApi.forwarded.length = 0;
    const catalog = convex();
    await handleApiProxyRequest(
      polar({ type: "product.updated", data: { id: "prod_1" } }),
      env,
      ctx,
      { fetcher: catalog.fetcher }
    );
    await Promise.all(pending.splice(0));
    expect(catalog.calls).toEqual([
      "https://upstream.example.convex.site/polar/events",
    ]);
    expect(teakApi.forwarded.map((f) => f.url)).toEqual([
      "https://teak-api.internal/polar/events",
    ]);
  });

  test("a catalog event is acknowledged only once teak-api took it too", async () => {
    let status = 500;
    const router: AccountRouterService = {
      fetch: () => Promise.resolve(new Response(null, { status })),
      route: () => Promise.resolve(on("convex")),
    };
    const env = { ...ENV, TEAK_API_EDGE: router };
    const deliver = async () => {
      const upstream = convex();
      const answer = await handleApiProxyRequest(
        new Request("https://teakvault.com/api/polar/events", {
          body: JSON.stringify({ type: "product.updated", data: { id: "p" } }),
          method: "POST",
        }),
        env,
        ctx,
        { fetcher: upstream.fetcher }
      );
      expect(upstream.calls).toHaveLength(1);
      return answer?.status;
    };
    // teak-api failed: Polar retries, and Convex takes the repeat.
    expect(await deliver()).toBe(502);
    // teak-api takes no writes yet: nothing to keep there.
    status = 501;
    expect(await deliver()).toBe(200);
    status = 202;
    expect(await deliver()).toBe(200);
  });
});
