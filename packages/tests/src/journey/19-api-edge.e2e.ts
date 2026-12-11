import { Effect } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import {
  as,
  createApiKey,
  effectTest,
  makeAccount,
  TeakStack,
  V1,
  type V1Answer,
} from "../effect";
import { connectMcp } from "../helpers/mcp";
import { expect } from "../helpers/test";

// The API edge (apps/core-worker/src/edge): it checks each credential once,
// charges the limits by it before reading a body, and hands the caller to
// the backend in the same invocation. Connect tokens for the API and MCP
// resources are in auth-runtime/consent.e2e.ts; MCP tools in 05-mcp.

/** A signed-in account: its AuthKit session and a key named Edge. */
const edgeAccount = (label: string) =>
  Effect.gen(function* () {
    const account = yield* makeAccount(label, { withoutKey: true });
    const { id: keyId, key } = yield* createApiKey(account.session, "Edge");
    return { ...account, key, keyId };
  });

/** One MCP `ping` with `key`. */
const mcpPing = (key: string) =>
  Effect.gen(function* () {
    const { mcpUrl } = yield* TeakStack;
    const http = yield* HttpClient.HttpClient;
    return yield* HttpClientRequest.post(mcpUrl).pipe(
      HttpClientRequest.bearerToken(key),
      HttpClientRequest.setHeader(
        "Accept",
        "application/json, text/event-stream"
      ),
      HttpClientRequest.bodyJsonUnsafe({
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
      }),
      http.execute,
      Effect.orDie
    );
  });

effectTest(
  "each credential is checked once, as its owner, and refused once revoked",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { email, key, keyId, session } = yield* edgeAccount("edge-auth");
    const me = (credential: string) =>
      v1.send("GET", "/v1/me").pipe(as(credential));

    const byKey = yield* me(key);
    expect(byKey.status).toBe(200);
    const { data } = byKey.body as { data: { email: string; id: string } };
    expect(data.email).toBe(email);
    // An AuthKit session reaches /v1 as the same user.
    expect((yield* me(session)).body).toMatchObject({ data: { id: data.id } });

    // The same key opens MCP and lists the catalog.
    const tools = yield* Effect.acquireUseRelease(
      Effect.promise(() => connectMcp(key)),
      (mcp) => Effect.promise(() => mcp.listTools()),
      (mcp) => Effect.promise(() => mcp.close())
    );
    expect(tools.tools.length).toBeGreaterThan(40);

    // A well-formed key nobody holds, and a token that isn't one.
    const unknown = yield* me(`teakapi_secret_live_abcd9999_${"e".repeat(64)}`);
    expect(unknown.status).toBe(401);
    expect(unknown.body).toMatchObject({ code: "INVALID_API_KEY" });
    expect((yield* me("not-a-credential")).status).toBe(401);

    // Revoked: refused on its very next request, on /v1 and MCP alike.
    yield* v1.call("revokeApiKey", { params: { keyId } }).pipe(as(session));
    expect((yield* me(key)).status).toBe(401);
    const mcpRefused = yield* mcpPing(key);
    expect(mcpRefused.status).toBe(401);
    expect(mcpRefused.headers["www-authenticate"]).toContain(
      "resource_metadata"
    );
  })
);

interface Answered {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly status: number;
}

/**
 * Sends `send` in bursts of 20 until one answers 429, at most 8 bursts, so
 * all of them land inside the limit's minute even on a busy machine.
 */
const burstUntilLimited = <A extends Answered, R>(
  send: Effect.Effect<A, never, R>
) =>
  Effect.gen(function* () {
    const statuses: number[] = [];
    let limited: A | undefined;
    for (let burst = 0; burst < 8 && !limited; burst++) {
      const answers = yield* Effect.all(
        Array.from({ length: 20 }, () => send),
        {
          concurrency: "unbounded",
        }
      );
      statuses.push(...answers.map((answer) => answer.status));
      limited ??= answers.find((answer) => answer.status === 429);
    }
    expect(statuses.filter((status) => status === 200).length).toBeGreaterThan(
      100
    );
    expect(statuses.every((status) => status === 200 || status === 429)).toBe(
      true
    );
    expect(limited?.status).toBe(429);
    // The edge's coarse limit says a minute; the caller's exact limit, in
    // their vault, says when its next token is due.
    const retryAfter = Number(limited?.headers["retry-after"]);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    return limited as A;
  });

effectTest(
  "past 120 requests a minute, the API answers 429 with when to retry",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { key } = yield* edgeAccount("edge-limit");
    const limited: V1Answer = yield* burstUntilLimited(
      v1.send("GET", "/v1/me").pipe(as(key))
    );
    expect(limited.body).toMatchObject({ code: "RATE_LIMITED" });
  })
);

effectTest(
  "past 120 requests a minute, MCP answers a JSON-RPC 429 with when to retry",
  Effect.gen(function* () {
    const { key } = yield* edgeAccount("edge-limit-mcp");
    // Only the limited answer's body is read; the rest are left unread.
    const limited: HttpClientResponse.HttpClientResponse =
      yield* burstUntilLimited(mcpPing(key));
    expect(yield* Effect.orDie(limited.json)).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -31_429, message: "Too many requests" },
    });
  })
);
