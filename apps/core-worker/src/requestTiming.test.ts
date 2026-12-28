import { afterEach, beforeEach, describe, expect, it } from "@teak/effect-test";
import { TEAK_CLIENT_HEADER } from "@teak/shared/publicApiHeaders";
import { Effect } from "effect";
import worker, { type Env } from "./index";
import { noteCaller, noteToolCall, timedRequest } from "./requestTiming";
import {
  resetIsolateStart,
  takeIsolateStart,
  vaultStartHeader,
} from "./startup/isolate";

interface Sent {
  distinct_id: string;
  event: string;
  properties: Record<string, unknown>;
}

const originalFetch = globalThis.fetch;
const originalRandom = Math.random;
let sent: Sent[];

beforeEach(() => {
  sent = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    sent.push(...JSON.parse(String(init.body)).batch);
    return Promise.resolve(Response.json({ status: 1 }));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  Math.random = originalRandom;
});

const API = "https://teakvault.com/api";

/** Answers `path` with `response`, and waits for what was sent. */
const time = Effect.fnUntraced(function* (
  path: string,
  response: Response,
  {
    coldStart = false,
    headers = {},
    note = () => undefined,
    token = "phc_test",
  }: {
    coldStart?: boolean;
    headers?: Record<string, string>;
    note?: (ctx: object) => void;
    token?: string;
  } = {}
) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
  };
  note(ctx);
  const answer = yield* timedRequest(
    {
      coldStart,
      ctx,
      // A test fixture value, not a real token.
      // nosemgrep: codacy.yaml.security.hard-coded-tokens
      env: { POSTHOG_PROJECT_TOKEN: token },
      request: new Request(`${API}${path}`, { headers }),
    },
    Effect.succeed(response)
  );
  yield* Effect.promise(() => Promise.all(pending));
  return answer;
});

const vaultStarted = () =>
  new Response("{}", { headers: [vaultStartHeader("isolate")] });

describe("request timing", () => {
  it.live("sends a CLI request that started a Worker, naming no one", () =>
    Effect.gen(function* () {
      const answer = yield* time("/v1/cards", Response.json({}), {
        coldStart: true,
        note: (ctx) => noteCaller(ctx, "cli"),
      });
      expect(answer.headers.get("Server-Timing")).toBe("worker;desc=start");
      expect(sent).toMatchObject([
        {
          distinct_id: "teak-anonymous",
          event: "api_request",
          properties: {
            caller_source: "cli",
            cold_start: true,
            outcome: "ok",
            route: "listCards",
            sample_rate: 1,
            status: 200,
          },
        },
      ]);
    })
  );

  it.live("sends every request whose vault started in a new isolate", () =>
    Effect.gen(function* () {
      Math.random = () => 0.99;
      yield* time("/v1/cards", vaultStarted(), {
        headers: { [TEAK_CLIENT_HEADER]: "apple" },
      });
      expect(sent[0]?.properties).toMatchObject({
        caller_source: "apple",
        cold_start: false,
        vault_start: "isolate",
      });
    })
  );

  it.live("sends a failed request's error code, and leaves its body", () =>
    Effect.gen(function* () {
      const answer = yield* time(
        "/v1/cards/secret-card",
        Response.json({ code: "NOT_FOUND", error: "x" }, { status: 404 }),
        { coldStart: true, note: (ctx) => noteCaller(ctx, "api") }
      );
      expect(sent[0]?.properties).toMatchObject({
        error_code: "NOT_FOUND",
        outcome: "error",
        route: "getCard",
      });
      expect(JSON.stringify(sent)).not.toContain("secret-card");
      expect(yield* Effect.promise(() => answer.json())).toMatchObject({
        code: "NOT_FOUND",
      });
    })
  );

  it.live("sends each MCP tool call beside its request", () =>
    Effect.gen(function* () {
      yield* time("/../mcp", Response.json({}), {
        coldStart: true,
        note: (ctx) => {
          noteCaller(ctx, "mcp");
          noteToolCall(ctx, {
            duration_ms: 12,
            outcome: "ok",
            tool: "teak_v1_list_cards",
          });
        },
      });
      expect(sent.map(({ event }) => event)).toEqual([
        "api_request",
        "mcp_tool_called",
      ]);
      expect(sent[0]?.properties.route).toBe("mcp");
      expect(sent[1]?.properties).toMatchObject({
        cold_start: true,
        duration_ms: 12,
        tool: "teak_v1_list_cards",
      });
    })
  );

  it.live("sends nothing for other paths, or without a token", () =>
    Effect.gen(function* () {
      yield* time("/v1/nothing", Response.json({}), { coldStart: true });
      yield* time("/../users/u1/x.png", Response.json({}), { coldStart: true });
      yield* time("/v1/cards", Response.json({}), {
        coldStart: true,
        token: "",
      });
      expect(sent).toEqual([]);
    })
  );
});

describe("a new isolate", () => {
  it.live("marks its first request only", () =>
    Effect.gen(function* () {
      resetIsolateStart();
      const health = () =>
        Effect.promise(() =>
          worker.fetch(
            new Request("https://files.teakvault.com/__health"),
            {} as Env,
            { waitUntil: () => undefined } as never
          )
        );
      const first = yield* health();
      const second = yield* health();
      expect(first.headers.get("Server-Timing")).toBe("worker;desc=start");
      expect(second.headers.get("Server-Timing")).toBeNull();
      expect(takeIsolateStart()).toBe(false);
    })
  );
});
