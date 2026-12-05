import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  handleMcpV1Request,
  oauthProtectedResourceV1,
} from "@teak/convex/mcp/httpServer";
import {
  buildProtectedResourceMetadata,
  discoveryV1,
  healthzV1,
  teakOAuthClients,
} from "@teak/convex/publicApi/http/meta";
import { TEAK_APP_RESOURCE_URI } from "@teak/convex/shared/mcp/appResource";
import { TEAK_V1_TOOLS } from "@teak/convex/shared/mcp/catalog";
import { buildInitializeResult } from "@teak/convex/shared/mcp/protocol";
import { drizzle } from "drizzle-orm/d1";
import { createApp } from "../app";
import { clearV1Callers } from "../auth/v1Caller";
import type { Env } from "../env";
import { insertKey } from "../global/apiKeys";
import * as globalSchema from "../global/schema";
import { type ReadCall, serveRead } from "../reads/serve";
import { CLIENT_ID, fakeAuthKit } from "../test/authKit";
import {
  CONNECT_ISSUER,
  fakeConnectIssuer,
  MCP_RESOURCE,
} from "../test/connectTokens";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { serveWrite, type WriteCall } from "../writes/serve";

// OAuth discovery and the MCP server through the whole app. The discovery
// documents are compared with what Convex's own handlers answer for the same
// settings; the MCP server runs its tools against a vault, as `/v1` would.

interface HttpAction {
  _handler: (ctx: unknown, request: Request) => Promise<Response>;
}

const CONNECT_CLIENTS = {
  WORKOS_CONNECT_CLI_CLIENT_ID: "client_01TEAKAPICLICONNECT",
  WORKOS_CONNECT_RAYCAST_CLIENT_ID: "client_01TEAKAPIRAYCASTCONNECT",
  WORKOS_CONNECT_CHROME_CLIENT_ID: "client_01TEAKAPICHROMECONNECT",
  WORKOS_CONNECT_FIREFOX_CLIENT_ID: "client_01TEAKAPIFIREFOXCONNECT",
};
// Convex reads its settings from `process.env`.
const CONVEX_SETTINGS = {
  WORKOS_AUTHKIT_DOMAIN: CONNECT_ISSUER,
  FILES_BASE: "https://files.example.test",
  ...CONNECT_CLIENTS,
};

const authKit = await fakeAuthKit();
const issuer = fakeConnectIssuer();
const app = createApp({ keySet: () => authKit.keySet });
let world: Scenario;
let apiKey: string;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  issuer.install();
  for (const [name, value] of Object.entries(CONVEX_SETTINGS)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
});
afterAll(() => {
  issuer.restore();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  clearV1Callers();
  ({ key: apiKey } = await insertKey(
    drizzle(world.d1, { schema: globalSchema }),
    {
      name: "MCP",
      now: Date.now(),
      ownerId: TEAK_USER,
      scopes: ["full_access"],
    }
  ));
});
afterEach(() => {
  delete process.env.PUBLIC_ORIGIN;
});

const env = (extra: Partial<Env> = {}) =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    TEAK_API_SERVES_WRITES: "true",
    ...CONVEX_SETTINGS,
    USER_VAULT: {
      getByName: () => ({
        serveRead: (call: ReadCall) => serveRead(world.stores, world.env, call),
        serveWrite: (call: WriteCall) =>
          serveWrite(world.writeStores, world.env, call),
        // The caller's own API limit (src/auth/rateLimits.ts), never hit here.
        chargeApiRequest: () => Promise.resolve({ ok: true }),
      }),
    },
    ...extra,
  }) as unknown as Env;

const fetchApp = (path: string, init: RequestInit = {}, extra = {}) =>
  app.fetch(new Request(`https://api.teakvault.com${path}`, init), env(extra));

describe("OAuth discovery", () => {
  test.each([
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ])("%s is Convex's document", async (path) => {
    const ours = await fetchApp(path);
    const convex = await (
      oauthProtectedResourceV1 as unknown as HttpAction
    )._handler({}, new Request(`https://api.teakvault.com${path}`));
    expect(ours.status).toBe(200);
    expect(await ours.json()).toEqual(await convex.json());
    expect(await fetchApp(path).then((r) => r.json())).toEqual(
      buildProtectedResourceMetadata()
    );
    expect(ours.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(ours.headers.get("Access-Control-Allow-Headers")).toBe(
      convex.headers.get("Access-Control-Allow-Headers")
    );
  });

  test("teak-oauth-clients.json is Convex's document", async () => {
    const path = "/.well-known/teak-oauth-clients.json";
    const ours = await fetchApp(path);
    const convex = await (teakOAuthClients as unknown as HttpAction)._handler(
      {},
      new Request(`https://api.teakvault.com${path}`)
    );
    expect(ours.status).toBe(200);
    const body = await ours.json();
    expect(body).toEqual(await convex.json());
    expect(body).toMatchObject({
      issuer: CONNECT_ISSUER,
      resource: MCP_RESOURCE,
      clients: { safari: CONNECT_CLIENTS.WORKOS_CONNECT_CLI_CLIENT_ID },
    });
    expect(ours.headers.get("Cache-Control")).toBe("public, max-age=300");
  });

  test.each(["https://api.teakvault.com/v1", "http://127.0.0.1:3211/v1"])(
    "GET %s is Convex's index",
    async (url) => {
      const ours = await app.fetch(new Request(url), env());
      const convex = await (discoveryV1 as unknown as HttpAction)._handler(
        {},
        new Request(url)
      );
      expect(ours.status).toBe(200);
      expect(await ours.json()).toEqual(await convex.json());
    }
  );

  test("GET /v1 names a self-hosted deployment's MCP server", async () => {
    process.env.PUBLIC_ORIGIN = "https://teak.example.com";
    const ours = await fetchApp(
      "/v1",
      {},
      {
        PUBLIC_ORIGIN: "https://teak.example.com",
      }
    );
    expect(((await ours.json()) as any).mcp.endpoint).toBe(
      "https://teak.example.com/mcp"
    );
  });

  test("answers 500 without a Connect issuer, as Convex's throw does", async () => {
    const ours = await fetchApp(
      "/.well-known/oauth-protected-resource",
      {},
      { WORKOS_AUTHKIT_DOMAIN: undefined }
    );
    expect(ours.status).toBe(500);
  });

  // The edge sends a request that names no account here (phase 15), so the
  // public health check must answer as Convex's does.
  test("GET /healthz is Convex's health check", async () => {
    const ours = await fetchApp("/healthz");
    const convex = await (healthzV1 as unknown as HttpAction)._handler(
      {},
      new Request("https://api.teakvault.com/healthz")
    );
    expect(ours.status).toBe(200);
    expect(await ours.json()).toEqual(await convex.json());
    expect(ours.headers.get("Content-Type")).toBe(
      convex.headers.get("Content-Type")
    );
    expect(ours.headers.get("Access-Control-Allow-Origin")).toBe(
      convex.headers.get("Access-Control-Allow-Origin")
    );
    expect(ours.headers.get("X-Request-Id")).toBeTruthy();
  });
});

let nextId = 1;

const mcp = async (
  body: unknown,
  { authorization = `Bearer ${apiKey}`, extra = {} } = {}
) => {
  const response = await fetchApp(
    "/mcp",
    {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: authorization,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    extra
  );
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: text ? (JSON.parse(text) as any) : null,
  };
};

const rpc = (method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id: nextId++,
  method,
  ...(params === undefined ? {} : { params }),
});

const callTool = (name: string, args: unknown) =>
  rpc("tools/call", { name, arguments: args });

describe("POST /mcp", () => {
  test("initialize and tools/list answer as Convex's server does", async () => {
    const init = rpc("initialize", { protocolVersion: "2025-06-18" });
    const ours = await mcp(init);
    expect(ours.status).toBe(200);
    expect(ours.body.result).toEqual(
      buildInitializeResult({ protocolVersion: "2025-06-18" })
    );

    const list = await mcp(rpc("tools/list"));
    expect(list.body.result.tools).toEqual(
      JSON.parse(JSON.stringify(TEAK_V1_TOOLS))
    );
    expect(list.headers.get("Access-Control-Expose-Headers")).toBe(
      "WWW-Authenticate, Mcp-Session-Id"
    );
  });

  test("a write tool saves a card from MCP, and a read tool finds it", async () => {
    const created = await mcp(
      callTool("teak_v1_create_card", { content: "Saved from MCP" })
    );
    expect(created.status).toBe(200);
    expect(created.body.result.isError).toBeUndefined();
    const cardId = created.body.result.structuredContent.cardId as string;
    expect(cardId).toBeString();
    expect(documents(world, vault.cards).map((card) => card.content)).toEqual([
      "Saved from MCP",
    ]);
    const events = documents(world, vault.workflowDispatches).filter(
      (row) => (row.params as any)?.event === "card_created"
    );
    expect((events[0]?.params as any)?.properties.source).toBe("mcp");

    const fetched = await mcp(callTool("teak_v1_get_card", { cardId }));
    expect(fetched.body.result.structuredContent).toMatchObject({
      id: cardId,
      content: "Saved from MCP",
    });
    const listed = await mcp(callTool("teak_v1_list_cards", {}));
    expect(
      listed.body.result.structuredContent.items.map((card: any) => card.id)
    ).toEqual([cardId]);
  });

  test("a write tool answers 501 where teak-api takes no writes", async () => {
    const created = await mcp(
      callTool("teak_v1_create_card", { content: "Not saved" }),
      { extra: { TEAK_API_SERVES_WRITES: undefined } }
    );
    expect(created.body.result).toMatchObject({
      isError: true,
      structuredContent: { status: 501, code: "NOT_SERVED" },
    });
    expect(documents(world, vault.cards)).toEqual([]);
  });

  test("a batch checks the credential for each tool call", async () => {
    const batch = await mcp([
      callTool("teak_v1_list_cards", {}),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      callTool("teak_v1_nope", {}),
      rpc("resources/read", { uri: TEAK_APP_RESOURCE_URI }),
    ]);
    expect(batch.status).toBe(200);
    expect(batch.body).toHaveLength(3);
    expect(batch.body[0].result.structuredContent.items).toEqual([]);
    expect(batch.body[1].error).toEqual({
      code: -32_602,
      message: "Unknown tool: teak_v1_nope",
    });
    expect(batch.body[2].result.contents[0].uri).toBe(TEAK_APP_RESOURCE_URI);
  });

  test("resources/read is Convex's answer", async () => {
    const message = rpc("resources/read", { uri: TEAK_APP_RESOURCE_URI });
    const ours = await mcp(message);
    const convex = await handleMcpV1Request(
      {
        runQuery: () => Promise.resolve(null),
        runMutation: () =>
          Promise.resolve({
            access: "full_access",
            keyId: "k",
            rateLimit: { ok: true },
            rateLimitKey: "component:k",
            userId: TEAK_USER,
          }),
      } as never,
      new Request("https://api.teakvault.com/mcp", {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(message),
      })
    );
    expect(ours.body).toEqual((await convex.json()) as any);
  });

  test("refuses a missing bearer with a challenge naming its metadata", async () => {
    const refused = await mcp(rpc("tools/list"), { authorization: "" });
    expect(refused.status).toBe(401);
    expect(refused.body).toEqual({
      code: "UNAUTHORIZED",
      error: "Missing or invalid Authorization header",
    });
    expect(refused.headers.get("WWW-Authenticate")).toBe(
      'Bearer resource_metadata="https://teakvault.com/.well-known/oauth-protected-resource/mcp"'
    );
  });

  test("takes a Connect token for the MCP resource, not one for the API", async () => {
    const ok = await mcp(callTool("teak_v1_list_cards", {}), {
      authorization: `Bearer ${await issuer.sign({ aud: MCP_RESOURCE })}`,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.result.isError).toBeUndefined();
    const refused = await mcp(rpc("tools/list"), {
      authorization: `Bearer ${await issuer.sign()}`,
    });
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe("UNAUTHORIZED");
  });

  test("answers what the transport can't take with HTTP errors", async () => {
    const get = await fetchApp("/mcp", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect(get.status).toBe(405);
    expect(get.headers.get("Allow")).toBe("POST, OPTIONS");
    const preflight = await fetchApp("/mcp", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect((await mcp([])).status).toBe(400);
    const notification = await mcp({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notification.status).toBe(202);
  });
});
