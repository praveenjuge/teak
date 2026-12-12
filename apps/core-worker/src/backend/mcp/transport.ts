import { Effect, type Layer, type Scope } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpEffect, HttpRouter, type HttpServerRequest } from "effect/http";

// Serves one MCP request with Effect's `McpServer` (effect/ai). A fresh
// server runs inside the request and ends with it: Workers spread requests
// over isolates, so nothing may outlive the request that made it.
//
// The 2026-07-28 revision is sessionless, so its messages go straight to
// the server. The 2025 revisions are sessionful, and Effect keeps their
// sessions in memory, which another isolate never sees. Teak has always
// served them without a session, so for those a session is opened inside
// the request (a synthetic `initialize`), the client's messages run in it,
// and the session id never leaves the request. A batch runs each message on
// its own in that session and answers them as one JSON array, as before.

/** Every revision Teak speaks, newest first. */
const PROTOCOLS = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05,
] as const;

const SESSIONLESS_VERSION = McpProtocol.v2026_07_28.protocolVersion;

const SESSIONFUL_VERSIONS: ReadonlySet<string> = new Set(
  PROTOCOLS.filter((protocol) => protocol.runtime._tag === "Stateful").map(
    (protocol) => protocol.protocolVersion
  )
);

/**
 * What a sessionful request without the header is answered in: the newest
 * 2025 revision, as the MCP SDK did, so `structuredContent` and `_meta`
 * (2025-06-18 on) reach clients that leave the header out.
 */
const DEFAULT_SESSIONFUL_VERSION = McpProtocol.v2025_11_25.protocolVersion;

const SESSION_HEADER = "mcp-session-id";
const VERSION_HEADER = "mcp-protocol-version";

/** Who the server says it is. */
export interface McpServerInfo {
  readonly icons?: ReadonlyArray<{
    readonly mimeType?: string;
    readonly sizes?: readonly string[];
    readonly src: string;
  }>;
  readonly instructions: string;
  readonly name: string;
  readonly title?: string;
  readonly version: string;
  readonly websiteUrl?: string;
}

export interface McpServeOptions<E> {
  /** The most bytes a request body may carry. */
  readonly maxBodyBytes: number;
  /** The tools, resources and prompts, built for this request. */
  readonly registrations: Layer.Layer<never, E, McpServer.McpServer>;
  readonly server: McpServerInfo;
}

/** One answer from the request's server, read whole. */
interface Answer {
  readonly headers: Headers;
  readonly status: number;
  readonly text: string;
}

const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code, message } },
    { status }
  );

const isMessage = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isInitialize = (value: unknown): boolean =>
  isMessage(value) && value.method === "initialize";

/** The JSON-RPC messages in an answer: a JSON body or SSE `data:` lines. */
const messagesIn = ({ headers, text }: Answer): unknown[] => {
  if (!text.trim()) {
    return [];
  }
  if (headers.get("content-type")?.includes("text/event-stream")) {
    return text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice("data: ".length)) as unknown);
  }
  const body = JSON.parse(text) as unknown;
  return Array.isArray(body) ? body : [body];
};

/** The answer as the client gets it: without the request's own session. */
const toResponse = ({ headers, status, text }: Answer): Response => {
  const out = new Headers(headers);
  out.delete(SESSION_HEADER);
  out.delete("content-length");
  return new Response(text || null, { headers: out, status });
};

/**
 * A request's own MCP server: sends one POST to it and reads the answer.
 * Lives in the surrounding scope.
 */
const requestServer = <E>(request: Request, options: McpServeOptions<E>) =>
  Effect.gen(function* () {
    const app = yield* HttpRouter.toHttpEffect(
      McpServer.layerHttp({
        ...options.server,
        path: "/mcp",
        protocols: PROTOCOLS,
        registrations: options.registrations,
        allowSubscriptions: false,
      })
    );
    const handler = HttpEffect.toWebHandlerWith<
      never,
      HttpServerRequest.HttpServerRequest | Scope.Scope
    >(yield* Effect.context<never>())(app);
    const url = new URL("/mcp", request.url);
    // CORS is the route's (`withMcpCors`); the server never sees an origin.
    const base = new Headers(request.headers);
    base.delete("origin");
    base.delete("content-length");
    return (body: string, headers: Record<string, string> = {}) => {
      const sent = new Headers(base);
      for (const [name, value] of Object.entries(headers)) {
        sent.set(name, value);
      }
      return Effect.gen(function* (): Effect.fn.Return<Answer> {
        const response = yield* Effect.promise(() =>
          handler(new Request(url, { body, headers: sent, method: "POST" }))
        );
        return {
          headers: response.headers,
          status: response.status,
          text: yield* Effect.promise(() => response.text()),
        };
      });
    };
  });

/** Opens a session inside the request for a sessionful revision. */
const openSession = (
  send: (
    body: string,
    headers?: Record<string, string>
  ) => Effect.Effect<Answer>,
  protocolVersion: string
) =>
  Effect.gen(function* () {
    const opened = yield* send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "teak-request", version: "1.0.0" },
        },
      })
    );
    const session = opened.headers.get(SESSION_HEADER);
    if (session === null) {
      return { _tag: "Refused" as const, answer: opened };
    }
    const headers = {
      [SESSION_HEADER]: session,
      [VERSION_HEADER]: protocolVersion,
    };
    yield* send(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      headers
    );
    return { _tag: "Opened" as const, headers };
  });

/**
 * Answers one MCP POST. `text` is its body and `body` the parsed JSON, or
 * undefined when it isn't JSON.
 */
export const serveMcpMessages = <E>(
  request: Request,
  text: string,
  body: unknown,
  options: McpServeOptions<E>
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    if (new TextEncoder().encode(text).byteLength > options.maxBodyBytes) {
      return jsonRpcError(413, -32_600, "Request body too large");
    }
    const send = yield* requestServer(request, options).pipe(Effect.orDie);
    const version = request.headers.get(VERSION_HEADER);
    const sessionful =
      body !== undefined &&
      !isInitialize(body) &&
      !(Array.isArray(body) && body.length === 0) &&
      version !== SESSIONLESS_VERSION &&
      (version === null || SESSIONFUL_VERSIONS.has(version));
    if (!sessionful) {
      return toResponse(yield* send(text));
    }
    const session = yield* openSession(
      send,
      version ?? DEFAULT_SESSIONFUL_VERSION
    );
    if (session._tag === "Refused") {
      return toResponse(session.answer);
    }
    if (!Array.isArray(body)) {
      return toResponse(yield* send(text, session.headers));
    }
    const answers = yield* Effect.forEach(
      body,
      (message) => send(JSON.stringify(message), session.headers),
      { concurrency: "unbounded" }
    );
    const messages = answers.flatMap(messagesIn);
    return messages.length === 0
      ? new Response(null, { status: 202 })
      : Response.json(messages);
  }).pipe(Effect.scoped, Effect.withSpan("mcp request"));
