import { describe, expect, test } from "bun:test";
import { handleApiProxyRequest } from "./apiProxy";
import type { EdgeRateLimitOutcome } from "./edgeRateLimit";
import {
  type ShadowReadInput,
  type ShadowReadsService,
  shadowRequestKind,
} from "./shadowReads";

// Shadow reads at the edge: for the one shadowed account, each read the
// proxy forwards to Convex is handed to teak-api with Convex's answer, after
// the client has its answer, and each write is noted. The client's answer
// is Convex's, byte for byte; no other account is touched.

const TEAK_USER = "teak_shadowed";
const WORKOS_USER = "user_01SHADOWED";

const jwtFor = (sub: string) =>
  [
    btoa(JSON.stringify({ alg: "RS256" })),
    btoa(JSON.stringify({ sub, sid: "session_01X" }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/[=]+$/, ""),
    "signature",
  ].join(".");

const setup = ({
  convexBody = '{"items":[{"id":"card_1"}]}',
  failing = false,
  identity,
}: {
  convexBody?: string;
  failing?: boolean;
  identity?: EdgeRateLimitOutcome;
} = {}) => {
  const reads: ShadowReadInput[] = [];
  const writes: { at: number; teakUserId: string }[] = [];
  const service: ShadowReadsService = {
    shadowRead: (input) => {
      if (failing) {
        return Promise.reject(new Error("teak-api is down"));
      }
      reads.push(input);
      return Promise.resolve();
    },
    noteWrite: (input) => {
      writes.push(input);
      return Promise.resolve();
    },
  };
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  };
  const upstream: string[] = [];
  const proxy = (request: Request) =>
    handleApiProxyRequest(
      request,
      {
        API_PUBLIC_HOST: "teakvault.com",
        API_UPSTREAM_ORIGIN: "https://upstream.example.convex.site",
        TEAK_API: service,
        TEAK_API_SHADOW_TEAK_USER_ID: TEAK_USER,
        TEAK_API_SHADOW_WORKOS_USER_ID: WORKOS_USER,
      },
      ctx,
      {
        fetcher: ((url: string) => {
          upstream.push(url);
          return Promise.resolve(
            new Response(convexBody, {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          );
        }) as typeof fetch,
        rateLimit: identity ? async () => identity : undefined,
      }
    );
  const settle = () => Promise.all(pending.splice(0));
  return { proxy, reads, settle, upstream, writes };
};

const appRead = (sub: string, body = '{"limit":5}') =>
  new Request("https://teakvault.com/api/app/cards/getCards", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwtFor(sub)}`,
      "Content-Type": "application/json",
    },
    body,
  });

describe("shadowRequestKind", () => {
  test("app queries and /v1 GETs are reads", () => {
    expect(shadowRequestKind("POST", "/app/cards/getCards")).toBe("read");
    expect(shadowRequestKind("GET", "/v1/cards")).toBe("read");
    expect(shadowRequestKind("GET", "/v1/cards/abc")).toBe("read");
  });

  test("mutations, writing actions, /v1 writes and MCP calls are writes", () => {
    expect(shadowRequestKind("POST", "/app/cards/createCard")).toBe("write");
    expect(shadowRequestKind("POST", "/app/cards/finalizeUploadedCard")).toBe(
      "write"
    );
    expect(shadowRequestKind("PATCH", "/v1/cards/abc")).toBe("write");
    expect(shadowRequestKind("POST", "/mcp")).toBe("write");
  });

  test("search rankings, signed links and discovery are neither", () => {
    expect(
      shadowRequestKind(
        "POST",
        "/app/search/semanticActions/requestSemanticResults"
      )
    ).toBeNull();
    expect(
      shadowRequestKind("POST", "/app/cards/refreshCardMediaUrl")
    ).toBeNull();
    expect(shadowRequestKind("GET", "/v1")).toBeNull();
    expect(shadowRequestKind("GET", "/healthz")).toBeNull();
  });
});

describe("the edge proxy's shadow", () => {
  test("hands the account's app read to teak-api with Convex's answer", async () => {
    const { proxy, reads, settle } = setup();
    const response = await proxy(appRead(WORKOS_USER));
    expect(await response?.text()).toBe('{"items":[{"id":"card_1"}]}');
    await settle();
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({
      teakUserId: TEAK_USER,
      method: "POST",
      path: "/app/cards/getCards",
      search: "",
      body: '{"limit":5}',
      convex: { status: 200, body: '{"items":[{"id":"card_1"}]}' },
    });
    expect(reads[0]?.authorization).toStartWith("Bearer ");
  });

  test("hands a /v1 read by the account's API key, which the edge resolved", async () => {
    const { proxy, reads, settle } = setup({
      identity: {
        attestation: null,
        identity: { key: `user:${TEAK_USER}`, source: "api_key" },
      },
    });
    await proxy(
      new Request("https://teakvault.com/api/v1/cards?limit=5", {
        headers: { Authorization: "Bearer teak_sk_test" },
      })
    );
    await settle();
    expect(reads.map((read) => [read.path, read.search])).toEqual([
      ["/v1/cards", "?limit=5"],
    ]);
  });

  test("never shadows a /v1 read for a token the edge didn't resolve", async () => {
    const { proxy, reads, settle } = setup();
    // An unrecognised credential claiming the account's WorkOS user.
    await proxy(
      new Request("https://teakvault.com/api/v1/cards?q=private", {
        headers: { Authorization: `Bearer ${jwtFor(WORKOS_USER)}` },
      })
    );
    await settle();
    expect(reads).toEqual([]);
  });

  test("leaves every other account alone", async () => {
    const { proxy, reads, settle, writes } = setup({
      identity: {
        attestation: null,
        identity: { key: "user:teak_someone", source: "api_key" },
      },
    });
    await proxy(appRead("user_01SOMEONEELSE"));
    await proxy(new Request("https://teakvault.com/api/v1/cards"));
    await settle();
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("notes the account's writes and compares nothing for them", async () => {
    const { proxy, reads, settle, writes } = setup();
    await proxy(
      new Request("https://teakvault.com/api/app/cards/createCard", {
        method: "POST",
        headers: { Authorization: `Bearer ${jwtFor(WORKOS_USER)}` },
        body: "{}",
      })
    );
    await settle();
    expect(reads).toEqual([]);
    expect(writes.map((write) => write.teakUserId)).toEqual([TEAK_USER]);
  });

  test("notes no write Convex refused", async () => {
    const reads: ShadowReadInput[] = [];
    const writes: unknown[] = [];
    await handleApiProxyRequest(
      new Request("https://teakvault.com/api/app/cards/createCard", {
        method: "POST",
        headers: { Authorization: `Bearer ${jwtFor(WORKOS_USER)}` },
        body: "{}",
      }),
      {
        API_PUBLIC_HOST: "teakvault.com",
        API_UPSTREAM_ORIGIN: "https://upstream.example.convex.site",
        TEAK_API: {
          shadowRead: (input) => {
            reads.push(input);
            return Promise.resolve();
          },
          noteWrite: (input) => {
            writes.push(input);
            return Promise.resolve();
          },
        },
        TEAK_API_SHADOW_TEAK_USER_ID: TEAK_USER,
        TEAK_API_SHADOW_WORKOS_USER_ID: WORKOS_USER,
      },
      { waitUntil: () => undefined },
      {
        fetcher: (() =>
          Promise.resolve(
            Response.json({ code: "UNAUTHENTICATED" }, { status: 401 })
          )) as unknown as typeof fetch,
      }
    );
    expect(writes).toEqual([]);
  });

  test("never changes or holds the client's answer when teak-api fails", async () => {
    const { proxy, settle } = setup({ failing: true });
    const response = await proxy(appRead(WORKOS_USER));
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("application/json");
    expect(await response?.text()).toBe('{"items":[{"id":"card_1"}]}');
    // The failure is logged in waitUntil, never thrown to the client.
    await settle();
  });

  test("skips answers too large to compare", async () => {
    const { proxy, reads, settle } = setup({
      convexBody: `"${"x".repeat(2_100_000)}"`,
    });
    const response = await proxy(appRead(WORKOS_USER));
    expect((await response?.text())?.length).toBe(2_100_002);
    await settle();
    expect(reads).toEqual([]);
  });

  test("does nothing without teak-api bound", async () => {
    const response = await handleApiProxyRequest(
      appRead(WORKOS_USER),
      {
        API_PUBLIC_HOST: "teakvault.com",
        API_UPSTREAM_ORIGIN: "https://upstream.example.convex.site",
        TEAK_API_SHADOW_TEAK_USER_ID: TEAK_USER,
        TEAK_API_SHADOW_WORKOS_USER_ID: WORKOS_USER,
      },
      { waitUntil: () => undefined },
      {
        fetcher: (async () => new Response("{}")) as unknown as typeof fetch,
      }
    );
    expect(response?.status).toBe(200);
  });
});
