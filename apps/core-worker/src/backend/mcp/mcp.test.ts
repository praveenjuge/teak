import { test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Client,
  StreamableHTTPClientTransport,
  type VersionNegotiationMode,
} from "@modelcontextprotocol/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/effect-test";
import { clientLists } from "@teak/shared/clientLists";
import { TEAK_APP_RESOURCE_URI } from "@teak/shared/mcp/appResource";
import { Effect } from "effect";
import { timedRequest } from "../../requestTiming";
import { createApp } from "../app";
import { requestBucket } from "../auth/rateLimits";
import type { Env } from "../env";
import { insertKey } from "../global/apiKeys";
import { authKit, CLIENT_ID } from "../test/authKit";
import {
  CONNECT_ISSUER,
  fakeConnectIssuer,
  MCP_RESOURCE,
} from "../test/connectTokens";
import { fakeVault, spendRequestLimit } from "../test/fakeVault";
import { testGlobal } from "../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { vaultRows } from "../vault/vaultSql";

// OAuth discovery and the MCP server through the whole app. The MCP server
// runs its tools against a vault, as `/v1` would.

const CONNECT_CLIENTS = {
  WORKOS_CONNECT_CLI_CLIENT_ID: "client_01TEAKAPICLICONNECT",
  WORKOS_CONNECT_RAYCAST_CLIENT_ID: "client_01TEAKAPIRAYCASTCONNECT",
  WORKOS_CONNECT_CHROME_CLIENT_ID: "client_01TEAKAPICHROMECONNECT",
  WORKOS_CONNECT_FIREFOX_CLIENT_ID: "client_01TEAKAPIFIREFOXCONNECT",
};
const PROCESS_SETTINGS = {
  WORKOS_AUTHKIT_DOMAIN: CONNECT_ISSUER,
  FILES_BASE: "https://files.example.test",
  ...CONNECT_CLIENTS,
};

const issuer = fakeConnectIssuer();
const app = createApp({ keySet: () => authKit.keySet });
let world: Scenario;
let apiKey: string;
let apiKeyBucket: string;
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

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      const inserted = yield* insertKey(testGlobal(world.d1), {
        name: "MCP",
        now: Date.now(),
        ownerId: TEAK_USER,
        scopes: ["full_access"],
      });
      apiKey = inserted.key;
      apiKeyBucket = requestBucket({
        rateLimitKey: `component:${inserted.keyId}`,
      });
    })
  )
);
afterEach(() => {
  delete process.env.PUBLIC_ORIGIN;
});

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
      getByName: () => fakeVault(world),
    },
    ...extra,
  }) as unknown as Env;

const fetchApp = (path: string, init: RequestInit = {}, extra = {}) =>
  Effect.promise(() =>
    app.fetch(new Request(`https://api.teakvault.com${path}`, init), env(extra))
  );

describe("OAuth discovery", () => {
  test.each([
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ])("%s describes the MCP resource", (path) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const ours = yield* fetchApp(path);
        expect(ours.status).toBe(200);
        expect(yield* Effect.promise(() => ours.json())).toEqual({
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
      })
    )
  );

  it.live("teak-oauth-clients.json names each app's Connect client", () =>
    Effect.gen(function* () {
      const ours = yield* fetchApp("/.well-known/teak-oauth-clients.json");
      expect(ours.status).toBe(200);
      expect(yield* Effect.promise(() => ours.json())).toEqual({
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
    })
  );

  it.live("GET /v1 names a self-hosted deployment's MCP server", () =>
    Effect.gen(function* () {
      process.env.PUBLIC_ORIGIN = "https://teak.example.com";
      const ours = yield* fetchApp(
        "/v1",
        {},
        {
          PUBLIC_ORIGIN: "https://teak.example.com",
        }
      );
      expect(
        ((yield* Effect.promise(() => ours.json())) as any).mcp.endpoint
      ).toBe("https://teak.example.com/mcp");
    })
  );

  it.live("answers 500 without a Connect issuer", () =>
    Effect.gen(function* () {
      const ours = yield* fetchApp(
        "/.well-known/oauth-protected-resource",
        {},
        { WORKOS_AUTHKIT_DOMAIN: undefined }
      );
      expect(ours.status).toBe(500);
    })
  );

  it.live("serves the client lists to anyone, the same until a deploy", () =>
    Effect.gen(function* () {
      const first = yield* fetchApp("/client-lists/v1.json");
      const again = yield* fetchApp("/client-lists/v1.json");
      expect(first.status).toBe(200);
      expect(first.headers.get("Cache-Control")).toBe("public, max-age=300");
      const lists = yield* Effect.promise(() => first.json());
      expect(lists).toEqual({
        version: expect.any(String),
        ...JSON.parse(JSON.stringify(clientLists())),
      });
      expect(again.headers.get("ETag")).toBe(`"${lists.version}"`);
    })
  );

  it.live("GET /healthz answers without an account", () =>
    Effect.gen(function* () {
      const ours = yield* fetchApp("/healthz");
      expect(ours.status).toBe(200);
      expect(yield* Effect.promise(() => ours.json())).toEqual({
        status: "ok",
        service: "teak-backend",
        version: "v1",
      });
      expect(ours.headers.get("Content-Type")).toBe(
        "application/json; charset=utf-8"
      );
      expect(ours.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(ours.headers.get("X-Request-Id")).toBeTruthy();
    })
  );
});

let nextId = 1;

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

const mcp = Effect.fnUntraced(function* (
  body: unknown,
  { authorization = `Bearer ${apiKey}`, extra = {} } = {}
) {
  const response = yield* fetchApp(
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
    yield* Effect.promise(() => response.text()),
    response.headers.get("Content-Type")
  );
  return {
    status: response.status,
    headers: response.headers,
    body: Array.isArray(body) ? answers : (answers[0] ?? null),
  };
});

const rpc = (method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id: nextId++,
  method,
  ...(params === undefined ? {} : { params }),
});

const callTool = (name: string, args: unknown) =>
  rpc("tools/call", { name, arguments: args });

describe("POST /mcp", () => {
  it.live("times each tool call for analytics", () =>
    Effect.gen(function* () {
      const originalFetch = globalThis.fetch;
      const sent: any[] = [];
      const pending: Promise<unknown>[] = [];
      const ctx = {
        waitUntil: (promise: Promise<unknown>) => {
          pending.push(promise);
        },
      };
      const request = new Request("https://teakvault.com/mcp", {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          callTool("teak_v1_get_card", { cardId: "missing" })
        ),
      });
      yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          globalThis.fetch = ((url: string, init: RequestInit) => {
            if (!String(url).includes("/batch/")) {
              return originalFetch(url, init);
            }
            sent.push(...JSON.parse(String(init.body)).batch);
            return Promise.resolve(Response.json({ status: 1 }));
          }) as unknown as typeof fetch;
        }),
        () =>
          timedRequest(
            {
              coldStart: true,
              ctx,
              // A test fixture value, not a real token.
              // nosemgrep: codacy.yaml.security.hard-coded-tokens
              env: { POSTHOG_PROJECT_TOKEN: "phc_test" },
              request: request.clone(),
            },
            Effect.promise(() =>
              app.fetch(request, env(), ctx as unknown as ExecutionContext)
            )
          ).pipe(Effect.andThen(Effect.promise(() => Promise.all(pending)))),
        () =>
          Effect.sync(() => {
            globalThis.fetch = originalFetch;
          })
      );
      const call = sent.find(({ event }) => event === "mcp_tool_called");
      expect(call?.properties).toMatchObject({
        outcome: "error",
        tool: "teak_v1_get_card",
      });
      expect(call?.properties.duration_ms).toBeGreaterThanOrEqual(0);
      expect(JSON.stringify(sent)).not.toContain("missing");
    })
  );

  it.live(
    "negotiates a protocol version it supports, never echoing one it doesn't",
    () =>
      Effect.gen(function* () {
        const initialize = (protocolVersion: string) =>
          rpc("initialize", {
            protocolVersion,
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          });
        const supported = yield* mcp(initialize("2025-06-18"));
        expect(supported.status).toBe(200);
        expect(supported.body.result.protocolVersion).toBe("2025-06-18");
        expect(supported.body.result.serverInfo.name).toBe("teak");
        expect(supported.body.result.instructions).toContain("Teak");
        expect(supported.body.result.capabilities).toMatchObject({
          tools: {},
          resources: {},
        });
        const unknown = yield* mcp(initialize("1999-01-01"));
        expect(unknown.body.result.protocolVersion).not.toBe("1999-01-01");
        expect(unknown.body.result.protocolVersion).toMatch(
          /^\d{4}-\d{2}-\d{2}$/u
        );
      })
  );

  it.live("lists the catalog's tools and the card view", () =>
    Effect.gen(function* () {
      const [tools, resources] = (yield* mcp([
        rpc("tools/list"),
        rpc("resources/list"),
      ])).body;
      const names = tools.result.tools.map(
        (tool: { name: string }) => tool.name
      );
      expect(names).toContain("teak_v1_search_cards");
      const getCard = tools.result.tools.find(
        (tool: { name: string }) => tool.name === "teak_v1_get_card"
      );
      expect(getCard._meta.ui.resourceUri).toBe(TEAK_APP_RESOURCE_URI);
      expect(getCard.annotations.readOnlyHint).toBe(true);
      expect(resources.result.resources[0].uri).toBe(TEAK_APP_RESOURCE_URI);
    })
  );

  it.live("a batch answers each message on its own", () =>
    Effect.gen(function* () {
      const batch = yield* mcp([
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
    })
  );

  it.live(
    "a lone message over the caller's limit gets a JSON-RPC 429; a batch charges each tool call",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];
        const spent = {
          USER_VAULT: { getByName: () => fakeVault(world, calls) },
        };
        yield* spendRequestLimit(world, apiKeyBucket);
        const ping = rpc("ping");
        const lone = yield* mcp(ping, { extra: spent });
        expect(lone.status).toBe(429);
        expect(lone.headers.get("Retry-After")).toMatch(/^\d+$/u);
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
        expect(calls).toEqual(["chargeApiRequest"]);

        // A tool call carries its charge, and does nothing once refused.
        const tool = yield* mcp(
          callTool("teak_v1_create_card", { content: "Over the limit" }),
          { extra: spent }
        );
        expect(tool.status).toBe(429);
        expect(tool.body.error.code).toBe(-31_429);
        expect(calls.slice(1)).toEqual(["serveWrite"]);
        expect(
          yield* vaultRows(world.stores.vault.sql`SELECT id FROM cards`)
        ).toEqual([]);

        // One refused for its arguments never reaches its operation.
        const invalid = yield* mcp(callTool("teak_v1_create_card", {}), {
          extra: spent,
        });
        expect(invalid.status).toBe(429);
        expect(calls.slice(2)).toEqual(["chargeApiRequest"]);

        const batch = yield* mcp(
          [callTool("teak_v1_list_cards", {}), rpc("tools/list")],
          { extra: spent }
        );
        expect(batch.status).toBe(200);
        expect(batch.body[0].result.structuredContent).toMatchObject({
          code: "RATE_LIMITED",
          status: 429,
        });
        expect(batch.body[1].result.tools.length).toBeGreaterThan(0);
        expect(calls.slice(3)).toEqual(["serveRead"]);
      })
  );

  it.live("card tools name each bad argument once", () =>
    Effect.gen(function* () {
      const batch = yield* mcp([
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
    })
  );

  it.live("refuses a missing bearer with a challenge naming its metadata", () =>
    Effect.gen(function* () {
      const refused = yield* mcp(rpc("tools/list"), { authorization: "" });
      expect(refused.status).toBe(401);
      expect(refused.body).toEqual({
        code: "UNAUTHORIZED",
        error: "Missing or invalid Authorization header",
      });
      expect(refused.headers.get("WWW-Authenticate")).toBe(
        'Bearer resource_metadata="https://teakvault.com/.well-known/oauth-protected-resource/mcp"'
      );
    })
  );

  it.live(
    "takes a Connect token for the MCP resource, not one for the API",
    () =>
      Effect.gen(function* () {
        const ok = yield* mcp(callTool("teak_v1_list_cards", {}), {
          authorization: `Bearer ${yield* issuer.sign({ aud: MCP_RESOURCE })}`,
        });
        expect(ok.status).toBe(200);
        expect(ok.body.result.isError).toBeUndefined();
        const refused = yield* mcp(rpc("tools/list"), {
          authorization: `Bearer ${yield* issuer.sign()}`,
        });
        expect(refused.status).toBe(401);
        expect(refused.body.code).toBe("UNAUTHORIZED");
      })
  );

  it.live("answers what the transport can't take with HTTP errors", () =>
    Effect.gen(function* () {
      const get = yield* fetchApp("/mcp", {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      expect(get.status).toBe(405);
      expect(get.headers.get("Allow")).toBe("POST, OPTIONS");
      const preflight = yield* fetchApp("/mcp", { method: "OPTIONS" });
      expect(preflight.status).toBe(204);
      expect((yield* mcp([])).status).toBe(400);
      const tooMany = yield* mcp(
        Array.from({ length: 101 }, () => rpc("ping"))
      );
      expect(tooMany.status).toBe(400);
      const notification = yield* mcp({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      expect(notification.status).toBe(202);
    })
  );
});

// The official MCP client, against the whole app: the 2026-07-28 revision and
// the 2025 `initialize` handshake most clients still run.
describe("MCP clients", () => {
  const connect = Effect.fnUntraced(function* (mode: VersionNegotiationMode) {
    const client = new Client(
      { name: "teak-test", version: "1.0.0" },
      { versionNegotiation: { mode } }
    );
    yield* Effect.promise(() =>
      client.connect(
        new StreamableHTTPClientTransport(
          new URL("https://api.teakvault.com/mcp"),
          {
            fetch: (url, init) =>
              app.fetch(new Request(url, init), env()) as Promise<Response>,
            requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
          }
        )
      )
    );
    return client;
  });

  test.each([
    ["2026-07-28", { pin: "2026-07-28" }],
    ["2025 handshake", "legacy"],
  ] as const)("%s lists tools, calls one and reads the card view", (_, mode) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* connect(mode as VersionNegotiationMode);
        yield* Effect.gen(function* () {
          const { tools } = yield* Effect.promise(() => client.listTools());
          expect(tools.length).toBeGreaterThan(40);
          const getCard = tools.find(
            (tool) => tool.name === "teak_v1_get_card"
          );
          expect(getCard?._meta?.ui).toEqual({
            resourceUri: TEAK_APP_RESOURCE_URI,
          });
          const listed: any = yield* Effect.promise(() =>
            client.callTool({
              name: "teak_v1_list_cards",
              arguments: {},
            })
          );
          expect(listed.isError).not.toBe(true);
          expect(listed.structuredContent.items).toEqual([]);
          const refused: any = yield* Effect.promise(() =>
            client.callTool({
              name: "teak_v1_get_card",
              arguments: {},
            })
          );
          expect(refused.isError).toBe(true);
          expect(refused.content[0].text).toBe(
            "INVALID_INPUT: `cardId` is required"
          );
          const view = yield* Effect.promise(() =>
            client.readResource({ uri: TEAK_APP_RESOURCE_URI })
          );
          expect(view.contents[0]).toMatchObject({
            text: CARD_VIEW,
            _meta: { ui: { prefersBorder: true } },
          });
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* Effect.promise(() => client.close());
            })
          )
        );
      })
    )
  );

  test.each([
    ["yes", "accept", false],
    ["no", "decline", true],
  ] as const)(
    "a 2026-07-28 client that can be asked confirms a delete (%s)",
    (_, action, kept) =>
      Effect.runPromise(
        Effect.gen(function* () {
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
          yield* Effect.promise(() =>
            client.connect(
              new StreamableHTTPClientTransport(
                new URL("https://api.teakvault.com/mcp"),
                {
                  fetch: (url, init) =>
                    app.fetch(
                      new Request(url, init),
                      env()
                    ) as Promise<Response>,
                  requestInit: {
                    headers: { Authorization: `Bearer ${apiKey}` },
                  },
                }
              )
            )
          );
          yield* Effect.gen(function* () {
            const { tools } = yield* Effect.promise(() => client.listTools());
            const deleteCard = tools.find(
              (tool) => tool.name === "teak_v1_delete_card"
            );
            expect(deleteCard?.inputSchema.required ?? []).not.toContain(
              "confirm"
            );
            const created: any = yield* Effect.promise(() =>
              client.callTool({
                name: "teak_v1_create_card",
                arguments: { content: "Delete me after asking" },
              })
            );
            const cardId = created.structuredContent.cardId as string;
            const deleted: any = yield* Effect.promise(() =>
              client.callTool({
                name: "teak_v1_delete_card",
                arguments: { cardId },
              })
            );
            expect(asked).toEqual(["Move card to Trash?"]);
            expect(deleted.isError === true).toBe(kept);
            const card: any = yield* Effect.promise(() =>
              client.callTool({
                name: "teak_v1_get_card",
                arguments: { cardId },
              })
            );
            expect(card.isError === true).toBe(!kept);
          }).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                yield* Effect.promise(() => client.close());
              })
            )
          );
        })
      )
  );

  it.live("serves the Teak skill the plugin ships", () =>
    Effect.gen(function* () {
      const listed = yield* mcp(rpc("skills/list"));
      expect(listed.body.result.skills).toEqual([
        expect.objectContaining({
          uri: "skill://teak/SKILL.md",
          frontmatter: expect.objectContaining({ name: "teak" }),
        }),
      ]);
      const read = yield* mcp(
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
    })
  );

  it.live("a client that can't be asked still has to pass confirm", () =>
    Effect.gen(function* () {
      const listed = yield* mcp(rpc("tools/list"));
      const deleteCard = listed.body.result.tools.find(
        (tool: { name: string }) => tool.name === "teak_v1_delete_card"
      );
      expect(deleteCard.inputSchema.required).toContain("confirm");
      const refused = yield* mcp(
        callTool("teak_v1_delete_card", { cardId: "k_missing" })
      );
      expect(refused.body.result.isError).toBe(true);
      expect(refused.body.result.content[0].text).toContain("confirm");
    })
  );

  it.live("a 2025 session never leaves the request", () =>
    Effect.gen(function* () {
      const opened = yield* mcp(
        rpc("initialize", {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        })
      );
      expect(opened.headers.get("Mcp-Session-Id")).toBeNull();
      const listed = yield* mcp(rpc("tools/list"), {});
      expect(listed.headers.get("Mcp-Session-Id")).toBeNull();
      expect(listed.body.result.tools.length).toBeGreaterThan(40);
    })
  );
});
