import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { unstable_readConfig } from "wrangler";
import {
  API_PROXY_MAX_BODY_BYTES,
  type ApiProxyEnv,
  type BackendEdge,
  handleApiProxyRequest,
  IN_WORKER_BACKEND_ORIGIN,
} from "./apiProxy";

const prodConfig = unstable_readConfig({
  config: resolve(import.meta.dir, "../../wrangler.jsonc"),
});

const PUBLIC_HOST = "teakvault.com";

interface UpstreamCall {
  body: string;
  headers: Headers;
  method: string;
  url: string;
}

const upstream = (
  respond: (call: UpstreamCall) => Response = () =>
    new Response('{"ok":true}', {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json",
      },
    })
) => {
  const calls: UpstreamCall[] = [];
  const edge: BackendEdge = {
    fetch: async (request) => {
      const call = {
        body: await request.text(),
        headers: new Headers(request.headers),
        method: request.method,
        url: request.url,
      };
      calls.push(call);
      return respond(call);
    },
    identity: () => Promise.resolve(null),
  };
  return { calls, edge };
};

const envWith = (edge: BackendEdge): ApiProxyEnv => ({
  API_PUBLIC_HOST: PUBLIC_HOST,
  BACKEND: edge,
});

class FakeCache {
  readonly entries = new Map<string, Response>();

  match(request: Request): Promise<Response | undefined> {
    return Promise.resolve(this.entries.get(request.url)?.clone());
  }

  async put(request: Request, response: Response): Promise<void> {
    const body = await response.arrayBuffer();
    this.entries.set(request.url, new Response(body, response));
  }
}

const pending: Promise<unknown>[] = [];
const ctx = {
  waitUntil(promise: Promise<unknown>) {
    pending.push(promise);
  },
};
const settle = async () => {
  await Promise.all(pending.splice(0));
};

const proxy = (
  request: Request,
  options: { cache?: FakeCache; edge?: BackendEdge } = {}
) =>
  handleApiProxyRequest(
    request,
    envWith(options.edge ?? upstream().edge),
    ctx,
    { cache: (options.cache ?? null) as Cache | null }
  );

const FORMER_DOCS_REWRITES = [
  { source: "/api", destination: "/v1" },
  { source: "/api/:path*", destination: "/:path*" },
  { source: "/mcp", destination: "/mcp" },
  { source: "/mcp/:path*", destination: "/mcp/:path*" },
  ...[
    "/.well-known/teak-oauth-clients.json",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ].map((path) => ({ source: path, destination: path })),
];

describe("parity with the docs site's former rewrites", () => {
  const rewrites = FORMER_DOCS_REWRITES.map((rewrite) => ({
    source: rewrite.source.replace(":path*", "v1/cards"),
    destination: rewrite.destination.replace(":path*", "v1/cards"),
  }));

  test("the production Worker answers them", () => {
    expect(prodConfig.vars.API_PUBLIC_HOST).toBe("teakvault.com");
    expect(prodConfig.routes).toContainEqual(
      expect.objectContaining({ pattern: "teakvault.com/api*" })
    );
  });

  test.each(rewrites)(
    "$source reaches the backend at $destination",
    async (rewrite) => {
      const { calls, edge } = upstream();
      const response = await handleApiProxyRequest(
        new Request(`https://teakvault.com${rewrite.source}?limit=5`),
        {
          API_PUBLIC_HOST: String(prodConfig.vars.API_PUBLIC_HOST),
          BACKEND: edge,
        },
        ctx
      );
      expect(response?.status).toBe(200);
      expect(calls.map((call) => call.url)).toEqual([
        `${IN_WORKER_BACKEND_ORIGIN}${rewrite.destination}?limit=5`,
      ]);
    }
  );

  test.each(rewrites)("a production route catches $source", (rewrite) => {
    const routePatterns = (prodConfig.routes ?? []).flatMap((route) =>
      typeof route === "object" && "zone_name" in route ? [route.pattern] : []
    );
    const url = `teakvault.com${rewrite.source}?limit=5`;
    expect(
      routePatterns.some((pattern) =>
        pattern.endsWith("*")
          ? url.startsWith(pattern.slice(0, -1))
          : url === pattern
      )
    ).toBe(true);
  });
});

describe("forwarding", () => {
  test("sends the method, body and credentials to the backend and returns its answer", async () => {
    const { calls, edge } = upstream(
      () => new Response('{"id":"card_1"}', { status: 201 })
    );
    const response = await proxy(
      new Request("https://teakvault.com/api/v1/cards", {
        method: "POST",
        body: '{"content":"hello"}',
        headers: {
          Authorization: "Bearer teak_sk_test",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.7",
          "CF-Ray": "abc123",
          "X-Forwarded-For": "198.51.100.1",
        },
      }),
      { edge }
    );

    expect(response?.status).toBe(201);
    expect(await response?.text()).toBe('{"id":"card_1"}');
    const [call] = calls;
    expect(call?.url).toBe(`${IN_WORKER_BACKEND_ORIGIN}/v1/cards`);
    expect(call?.method).toBe("POST");
    expect(call?.body).toBe('{"content":"hello"}');
    expect(call?.headers.get("authorization")).toBe("Bearer teak_sk_test");
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(call?.headers.get("cf-ray")).toBeNull();
    expect(call?.headers.get("cf-connecting-ip")).toBeNull();
    expect(call?.headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(call?.headers.get("x-forwarded-host")).toBe("teakvault.com");
  });

  test("adds the site's security headers to the backend's response", async () => {
    const { edge } = upstream(
      () =>
        new Response("{}", {
          headers: { "Access-Control-Allow-Origin": "*" },
        })
    );
    const response = await proxy(new Request("https://teakvault.com/mcp"), {
      edge,
    });
    expect(response?.headers.get("access-control-allow-origin")).toBe("*");
    expect(response?.headers.get("x-frame-options")).toBe("DENY");
    expect(response?.headers.get("strict-transport-security")).toBe(
      "max-age=63072000; includeSubDomains; preload"
    );
    expect(response?.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'none'"
    );
  });

  const streamedBody = (chunk: Uint8Array, count: number) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < count; index++) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });

  test("refuses a streamed body that passes the proxy's limit without a declared length", async () => {
    const { calls, edge } = upstream();
    const megabyte = new Uint8Array(1_000_000);
    const request = new Request("https://teakvault.com/api/v1/cards", {
      method: "POST",
      body: streamedBody(megabyte, API_PROXY_MAX_BODY_BYTES / 1_000_000 + 1),
    });
    expect(request.headers.get("content-length")).toBeNull();
    const response = await proxy(request, { edge });
    expect(response?.status).toBe(413);
    expect(await response?.json()).toEqual({
      code: "CONTENT_TOO_LARGE",
      error: "Request body is too large",
    });
    expect(calls).toHaveLength(0);
  });
});

describe("edge rate limits", () => {
  const withLimit = (
    outcome: { response: Response } | { attestation: string | null },
    edge: BackendEdge
  ) =>
    handleApiProxyRequest(
      new Request("https://teakvault.com/api/v1/me", {
        headers: {
          Authorization: "Bearer teak_key",
          "x-teak-edge-rate-limit": "9999999999.forged",
        },
      }),
      envWith(edge),
      ctx,
      { rateLimit: () => Promise.resolve(outcome) }
    );

  test("forwards the Worker's attestation and never the client's", async () => {
    const { calls, edge } = upstream();
    await withLimit({ attestation: "1700000000.signed" }, edge);
    expect(calls[0]?.headers.get("x-teak-edge-rate-limit")).toBe(
      "1700000000.signed"
    );

    const unattested = upstream();
    await withLimit({ attestation: null }, unattested.edge);
    expect(
      unattested.calls[0]?.headers.get("x-teak-edge-rate-limit")
    ).toBeNull();
  });

  test("leaves a Teak app's session on /v1 to the backend's limits", async () => {
    const jwt = (payload: object) =>
      [{ alg: "RS256" }, payload, "sig"]
        .map((part) =>
          typeof part === "string"
            ? part
            : Buffer.from(JSON.stringify(part)).toString("base64url")
        )
        .join(".");
    const limited = (token: string) =>
      handleApiProxyRequest(
        new Request("https://teakvault.com/api/v1/me", {
          headers: { Authorization: `Bearer ${token}` },
        }),
        { ...envWith(upstream().edge), WORKOS_CLIENT_ID: "client_TEAK" },
        ctx,
        {
          rateLimit: () =>
            Promise.resolve({ response: new Response("{}", { status: 429 }) }),
        }
      ).then((response) => response?.status);
    const session = jwt({
      iss: "https://api.workos.com/user_management/client_TEAK",
    });
    expect(await limited(session)).toBe(200);
    // A Connect token or API key is limited here as before.
    expect(await limited(jwt({ iss: "https://auth.example/connect" }))).toBe(
      429
    );
    expect(await limited("teakapi_secret_live_abc_def")).toBe(429);
  });

  test("refuses a streamed body before reading it", async () => {
    const { calls, edge } = upstream();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) {
          controller.enqueue(new Uint8Array(1024));
        }
      },
    });
    const response = await Promise.race([
      handleApiProxyRequest(
        new Request("https://teakvault.com/api/v1/cards", {
          method: "POST",
          body,
        }),
        envWith(edge),
        ctx,
        {
          rateLimit: () =>
            Promise.resolve({ response: new Response("{}", { status: 429 }) }),
        }
      ),
      new Promise<"still reading">((resolve) =>
        setTimeout(() => resolve("still reading"), 500)
      ),
    ]);
    expect(response).not.toBe("still reading");
    expect((response as Response | null)?.status).toBe(429);
    expect(calls).toHaveLength(0);
  });
});

describe("upstream origin pinning", () => {
  test.each(["/api//evil.example/x", "/api/\\evil.example/x"])(
    "%s still goes to the backend",
    async (path) => {
      const { calls, edge } = upstream();
      await proxy(new Request(`https://teakvault.com${path}`), { edge });
      expect(calls).toHaveLength(1);
      expect(new URL(calls[0]?.url ?? "").origin).toBe(
        IN_WORKER_BACKEND_ORIGIN
      );
    }
  );
});

describe("requests the proxy leaves alone", () => {
  test.each([
    ["the files host", "https://files.teakvault.com/api/v1/cards"],
    ["a path the route caught only by prefix", "https://teakvault.com/apis"],
  ])("%s", async (_label, url) => {
    const { calls, edge } = upstream();
    expect(await proxy(new Request(url), { edge })).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("edge-cached discovery documents", () => {
  test.each([
    [
      "an authorized request",
      new Request(
        "https://teakvault.com/.well-known/oauth-protected-resource",
        {
          headers: { Authorization: "Bearer token" },
        }
      ),
      200,
    ],
    [
      "an error response",
      new Request("https://teakvault.com/.well-known/teak-oauth-clients.json"),
      503,
    ],
  ])("does not cache %s", async (_label, request, status) => {
    const cache = new FakeCache();
    const { calls, edge } = upstream(() => new Response("{}", { status }));
    await proxy(request.clone(), { cache, edge });
    await settle();
    await proxy(request.clone(), { cache, edge });
    expect(calls).toHaveLength(2);
    expect(cache.entries.size).toBe(0);
  });
});

describe("every API surface", () => {
  test("goes to the backend with its path, query, body and credentials", async () => {
    const { calls, edge } = upstream(() => Response.json({ from: "teak-api" }));
    const requests = [
      new Request("https://teakvault.com/api/app/cards/getCards", {
        body: "{}",
        headers: { authorization: "Bearer session.jwt.sig" },
        method: "POST",
      }),
      new Request("https://teakvault.com/api/v1/cards?limit=5", {
        headers: { authorization: "Bearer teak_sk_test" },
      }),
      new Request("https://teakvault.com/mcp", {
        body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        method: "POST",
      }),
    ];
    for (const request of requests) {
      const response = await proxy(request, { edge });
      expect(await response?.json()).toEqual({ from: "teak-api" });
      expect(response?.headers.get("x-frame-options")).toBe("DENY");
    }
    expect(
      calls.map((call) => ({
        auth: call.headers.get("authorization"),
        body: call.body,
        forwardedHost: call.headers.get("x-forwarded-host"),
        method: call.method,
        url: call.url,
      }))
    ).toEqual([
      {
        auth: "Bearer session.jwt.sig",
        body: "{}",
        forwardedHost: "teakvault.com",
        method: "POST",
        url: `${IN_WORKER_BACKEND_ORIGIN}/app/cards/getCards`,
      },
      {
        auth: "Bearer teak_sk_test",
        body: "",
        forwardedHost: "teakvault.com",
        method: "GET",
        url: `${IN_WORKER_BACKEND_ORIGIN}/v1/cards?limit=5`,
      },
      {
        auth: null,
        body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        forwardedHost: "teakvault.com",
        method: "POST",
        url: `${IN_WORKER_BACKEND_ORIGIN}/mcp`,
      },
    ]);
  });

  test("a deployment without the backend bound serves no API", async () => {
    expect(
      await handleApiProxyRequest(
        new Request("https://teakvault.com/api/v1/cards"),
        { API_PUBLIC_HOST: PUBLIC_HOST },
        ctx
      )
    ).toBeNull();
  });
});
