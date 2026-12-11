import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Client,
  StreamableHTTPClientTransport,
  type VersionNegotiationMode,
} from "@modelcontextprotocol/client";
import { TEAK_APP_RESOURCE_URI } from "@teak/shared/mcp/appResource";
import { Effect } from "effect";
import { createApp } from "../app";
import type { Env } from "../env";
import { insertKey } from "../global/apiKeys";
import { type ReadCall, serveRead } from "../reads/serve";
import { CLIENT_ID, fakeAuthKit } from "../test/authKit";
import {
  CONNECT_ISSUER,
  fakeConnectIssuer,
  MCP_RESOURCE,
} from "../test/connectTokens";
import { testGlobal } from "../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { serveWrite, type WriteCall } from "../writes/serve";

// OAuth discovery and the MCP server through the whole app. The MCP server
// runs its tools against a vault, as `/v1` would.

const CONNECT_CLIENTS = {
  WORKOS_CONNECT_CLI_CLIENT_ID: "client_01TEAKAPICLICONNECT",
  WORKOS_CONNECT_RAYCAST_CLIENT_ID: "client_01TEAKAPIRAYCASTCONNECT",
  WORKOS_CONNECT_CHROME_CLIENT_ID: "client_01TEAKAPICHROMECONNECT",
  WORKOS_CONNECT_FIREFOX_CLIENT_ID: "client_01TEAKAPIFIREFOXCONNECT",
};
// Some settings are read from `process.env`.
const PROCESS_SETTINGS = {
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
  for (const [name, value] of Object.entries(PROCESS_SETTINGS)) {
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
  ({ key: apiKey } = await Effect.runPromise(
    insertKey(testGlobal(world.d1), {
      name: "MCP",
      now: Date.now(),
      ownerId: TEAK_USER,
      scopes: ["full_access"],
    })
  ));
});
afterEach(() => {
  delete process.env.PUBLIC_ORIGIN;
});

/** The built card view, as the Worker's assets serve it. */
const CARD_VIEW = "<!doctype html><title>Teak</title>";
const ASSETS = {
  fetch: (url: string) =>
    Promise.resolve(
      new URL(url).pathname === "/mcp-app/"
        ? new Response(CARD_VIEW)
        : new Response(null, { status: 404 })
    ),
};

const env = (extra: Partial<Env> = {}) =>
  ({
    ASSETS,
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    ...PROCESS_SETTINGS,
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
  ])("%s describes the MCP resource", async (path) => {
    const ours = await fetchApp(path);
    expect(ours.status).toBe(200);
    expect(await ours.json()).toEqual({
      resource: MCP_RESOURCE,
      authorization_servers: [CONNECT_ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "profile", "email", "offline_access"],
      resource_name: "Teak",
    });
    expect(ours.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(ours.headers.get("Access-Control-Allow-Headers")).toBe(
      "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Mcp-Method, Mcp-Name"
    );
  });

  test("teak-oauth-clients.json names each app's Connect client", async () => {
    const ours = await fetchApp("/.well-known/teak-oauth-clients.json");
    expect(ours.status).toBe(200);
    expect(await ours.json()).toEqual({
      primary: "workos",
      issuer: CONNECT_ISSUER,
      clients: {
        cli: CONNECT_CLIENTS.WORKOS_CONNECT_CLI_CLIENT_ID,
        raycast: CONNECT_CLIENTS.WORKOS_CONNECT_RAYCAST_CLIENT_ID,
        chrome: CONNECT_CLIENTS.WORKOS_CONNECT_CHROME_CLIENT_ID,
        firefox: CONNECT_CLIENTS.WORKOS_CONNECT_FIREFOX_CLIENT_ID,
        safari: CONNECT_CLIENTS.WORKOS_CONNECT_CLI_CLIENT_ID,
      },
      resource: MCP_RESOURCE,
      authorization_endpoint: `${CONNECT_ISSUER}/oauth2/authorize`,
      token_endpoint: `${CONNECT_ISSUER}/oauth2/token`,
      code_challenge_methods_supported: ["S256"],
    });
    expect(ours.headers.get("Cache-Control")).toBe("public, max-age=300");
  });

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

  test("answers 500 without a Connect issuer", async () => {
    const ours = await fetchApp(
      "/.well-known/oauth-protected-resource",
      {},
      { WORKOS_AUTHKIT_DOMAIN: undefined }
    );
    expect(ours.status).toBe(500);
  });

  // The edge sends a request that names no account here.
  test("GET /healthz answers without an account", async () => {
    const ours = await fetchApp("/healthz");
    expect(ours.status).toBe(200);
    expect(await ours.json()).toEqual({
      status: "ok",
      service: "teak-api",
      version: "v1",
    });
    expect(ours.headers.get("Content-Type")).toBe(
      "application/json; charset=utf-8"
    );
    expect(ours.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(ours.headers.get("X-Request-Id")).toBeTruthy();
  });
});

let nextId = 1;

/**
 * The JSON-RPC answers in a response: Streamable HTTP's SSE events, or a
 * JSON body. A batch's answers come back in the order of their ids.
 */
const answersIn = (text: string, contentType: string | null): any[] => {
  if (!text) {
    return [];
  }
  if (!contentType?.includes("text/event-stream")) {
    const body = JSON.parse(text);
    return Array.isArray(body) ? body : [body];
  }
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice("data: ".length)))
    .sort((a, b) => Number(a.id) - Number(b.id));
};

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
  const answers = answersIn(
    await response.text(),
    response.headers.get("Content-Type")
  );
  return {
    status: response.status,
    headers: response.headers,
    body: Array.isArray(body) ? answers : (answers[0] ?? null),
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
  test("negotiates a protocol version it supports, never echoing one it doesn't", async () => {
    const initialize = (protocolVersion: string) =>
      rpc("initialize", {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      });
    const supported = await mcp(initialize("2025-06-18"));
    expect(supported.status).toBe(200);
    expect(supported.body.result.protocolVersion).toBe("2025-06-18");
    expect(supported.body.result.serverInfo.name).toBe("teak");
    expect(supported.body.result.instructions).toContain("Teak");
    expect(supported.body.result.capabilities).toMatchObject({
      tools: {},
      resources: {},
    });
    const unknown = await mcp(initialize("1999-01-01"));
    expect(unknown.body.result.protocolVersion).not.toBe("1999-01-01");
    expect(unknown.body.result.protocolVersion).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });

  test("lists the catalog's tools and the card view", async () => {
    const [tools, resources] = (
      await mcp([rpc("tools/list"), rpc("resources/list")])
    ).body;
    const names = tools.result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toContain("teak_v1_search_cards");
    const getCard = tools.result.tools.find(
      (tool: { name: string }) => tool.name === "teak_v1_get_card"
    );
    expect(getCard._meta.ui.resourceUri).toBe(TEAK_APP_RESOURCE_URI);
    expect(getCard.annotations.readOnlyHint).toBe(true);
    expect(resources.result.resources[0].uri).toBe(TEAK_APP_RESOURCE_URI);
  });

  test("a batch answers each message on its own", async () => {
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
      message: "Tool 'teak_v1_nope' not found",
    });
    expect(batch.body[2].result.contents[0].uri).toBe(TEAK_APP_RESOURCE_URI);
    expect(batch.body[2].result.contents[0].text).toBe(CARD_VIEW);
  });

  test("a lone message over the caller's limit gets a JSON-RPC 429; a batch charges each tool call", async () => {
    const charges: string[] = [];
    const spent = {
      USER_VAULT: {
        getByName: () => ({
          serveRead: (call: ReadCall) =>
            serveRead(world.stores, world.env, call),
          chargeApiRequest: (_teakUserId: string, key: string) => {
            charges.push(key);
            return Promise.resolve({ ok: false, retryAt: Date.now() + 2500 });
          },
        }),
      },
    };
    const ping = rpc("ping");
    const lone = await mcp(ping, { extra: spent });
    expect(lone.status).toBe(429);
    expect(lone.headers.get("Retry-After")).toMatch(/^[1-3]$/u);
    expect(lone.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(lone.body).toEqual({
      jsonrpc: "2.0",
      id: ping.id,
      error: {
        code: -31_429,
        message: "Too many requests",
        data: { retryAt: expect.any(Number) },
      },
    });
    expect(charges).toHaveLength(1);

    const batch = await mcp(
      [callTool("teak_v1_list_cards", {}), rpc("tools/list")],
      { extra: spent }
    );
    expect(batch.status).toBe(200);
    expect(batch.body[0].result.structuredContent).toMatchObject({
      code: "RATE_LIMITED",
      status: 429,
    });
    expect(batch.body[1].result.tools.length).toBeGreaterThan(0);
    expect(charges).toHaveLength(2);
  });

  test("card tools name each bad argument once", async () => {
    const batch = await mcp([
      callTool("teak_v1_create_card", {}),
      callTool("teak_v1_create_card", { fileKey: "f/1" }),
      callTool("teak_v1_update_card", { cardId: "card_1" }),
    ]);
    expect(
      batch.body.map(
        (reply: { result: { content: [{ text: string }] } }) =>
          reply.result.content[0].text
      )
    ).toEqual([
      "INVALID_INPUT: Send `content`, `url` or `fileKey`",
      "INVALID_INPUT: `fileName` is required with `fileKey`; `mimeType` is required with `fileKey`",
      "INVALID_INPUT: Send at least one of `content`, `url`, `notes`, `tags`, `metadataTitle`, `removeAiTags`, `addColors`, `removeColors`",
    ]);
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
    const tooMany = await mcp(Array.from({ length: 101 }, () => rpc("ping")));
    expect(tooMany.status).toBe(400);
    const notification = await mcp({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notification.status).toBe(202);
  });
});

// The official MCP client, against the whole app: the 2026-07-28 revision and
// the 2025 `initialize` handshake most clients still run.
describe("MCP clients", () => {
  const connect = async (mode: VersionNegotiationMode) => {
    const client = new Client(
      { name: "teak-test", version: "1.0.0" },
      { versionNegotiation: { mode } }
    );
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL("https://api.teakvault.com/mcp"),
        {
          fetch: (url, init) =>
            app.fetch(new Request(url, init), env()) as Promise<Response>,
          requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
        }
      )
    );
    return client;
  };

  test.each([
    ["2026-07-28", { pin: "2026-07-28" }],
    ["2025 handshake", "legacy"],
  ] as const)(
    "%s lists tools, calls one and reads the card view",
    async (_, mode) => {
      const client = await connect(mode as VersionNegotiationMode);
      try {
        const { tools } = await client.listTools();
        expect(tools.length).toBeGreaterThan(40);
        const getCard = tools.find((tool) => tool.name === "teak_v1_get_card");
        expect(getCard?._meta?.ui).toEqual({
          resourceUri: TEAK_APP_RESOURCE_URI,
        });
        const listed: any = await client.callTool({
          name: "teak_v1_list_cards",
          arguments: {},
        });
        expect(listed.isError).not.toBe(true);
        expect(listed.structuredContent.items).toEqual([]);
        const refused: any = await client.callTool({
          name: "teak_v1_get_card",
          arguments: {},
        });
        expect(refused.isError).toBe(true);
        expect(refused.content[0].text).toBe(
          "INVALID_INPUT: `cardId` is required"
        );
        const view = await client.readResource({ uri: TEAK_APP_RESOURCE_URI });
        expect(view.contents[0]).toMatchObject({
          text: CARD_VIEW,
          _meta: { ui: { prefersBorder: true } },
        });
      } finally {
        await client.close();
      }
    }
  );

  test.each([
    ["yes", "accept", false],
    ["no", "decline", true],
  ] as const)(
    "a 2026-07-28 client that can be asked confirms a delete (%s)",
    async (_, action, kept) => {
      const client = new Client({ name: "teak-test", version: "1.0.0" }, {
        capabilities: { elicitation: { form: {} } },
        inputRequired: { autoFulfill: true },
        versionNegotiation: { mode: { pin: "2026-07-28" } },
      } as never);
      const asked: string[] = [];
      client.setRequestHandler("elicitation/create", (request: any) => {
        asked.push(request.params.message);
        return Promise.resolve(
          action === "accept"
            ? { action, content: { confirm: true } }
            : { action }
        );
      });
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL("https://api.teakvault.com/mcp"),
          {
            fetch: (url, init) =>
              app.fetch(new Request(url, init), env()) as Promise<Response>,
            requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
          }
        )
      );
      try {
        const { tools } = await client.listTools();
        const deleteCard = tools.find(
          (tool) => tool.name === "teak_v1_delete_card"
        );
        expect(deleteCard?.inputSchema.required ?? []).not.toContain("confirm");
        const created: any = await client.callTool({
          name: "teak_v1_create_card",
          arguments: { content: "Delete me after asking" },
        });
        const cardId = created.structuredContent.cardId as string;
        const deleted: any = await client.callTool({
          name: "teak_v1_delete_card",
          arguments: { cardId },
        });
        expect(asked).toEqual(["Move card to Trash?"]);
        expect(deleted.isError === true).toBe(kept);
        const card: any = await client.callTool({
          name: "teak_v1_get_card",
          arguments: { cardId },
        });
        // A trashed card reads as not found.
        expect(card.isError === true).toBe(!kept);
      } finally {
        await client.close();
      }
    }
  );

  test("serves the Teak skill the plugin ships", async () => {
    const listed = await mcp(rpc("skills/list"));
    expect(listed.body.result.skills).toEqual([
      expect.objectContaining({
        uri: "skill://teak/SKILL.md",
        frontmatter: expect.objectContaining({ name: "teak" }),
      }),
    ]);
    const read = await mcp(
      rpc("resources/read", { uri: "skill://teak/SKILL.md" })
    );
    expect(read.body.result.contents[0].text).toBe(
      readFileSync(
        join(
          import.meta.dir,
          "../../../../../plugins/teak/skills/teak/SKILL.md"
        ),
        "utf8"
      )
    );
  });

  test("a client that can't be asked still has to pass confirm", async () => {
    const listed = await mcp(rpc("tools/list"));
    const deleteCard = listed.body.result.tools.find(
      (tool: { name: string }) => tool.name === "teak_v1_delete_card"
    );
    expect(deleteCard.inputSchema.required).toContain("confirm");
    const refused = await mcp(
      callTool("teak_v1_delete_card", { cardId: "k_missing" })
    );
    expect(refused.body.result.isError).toBe(true);
    expect(refused.body.result.content[0].text).toContain("confirm");
  });

  test("a 2025 session never leaves the request", async () => {
    const opened = await mcp(
      rpc("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      })
    );
    expect(opened.headers.get("Mcp-Session-Id")).toBeNull();
    const listed = await mcp(rpc("tools/list"), {});
    expect(listed.headers.get("Mcp-Session-Id")).toBeNull();
    expect(listed.body.result.tools.length).toBeGreaterThan(40);
  });
});
