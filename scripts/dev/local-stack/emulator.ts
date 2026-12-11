import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from "node:http";
import { createEmulator } from "@workos/emulate";
import { Clock, Data, Effect, Option, Schema, type Scope } from "effect";
import {
  Cookies,
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
} from "effect/http";
import { emulatorSeed, type StackPorts, stackUrls } from "./config.ts";
import type { emulatorDevIdentity } from "./devAccount.ts";

// Hosted AuthKit treats a refresh token as single use, but replaying it
// within 30 seconds returns the same rotated tokens, so a refresh the browser
// abandoned mid-navigation doesn't end the session
// (https://workos.com/docs/authkit/session-resilience). The emulator rotates
// with no grace window, so a small proxy in front of it adds production's.
const REFRESH_GRACE_MS = 30_000;
const APPLE_APP_REDIRECT_URI = "teak://auth/callback";

interface Forwarded {
  body: string;
  headers: [string, string][];
  status: number;
}

const JsonBody = Schema.fromJsonString(Schema.Unknown);

const formFields = (
  body: string,
  contentType: string | undefined
): Record<string, unknown> => {
  if (!contentType?.includes("json")) {
    return Object.fromEntries(new URLSearchParams(body));
  }
  const parsed = Option.getOrUndefined(
    Schema.decodeUnknownOption(JsonBody)(body)
  );
  return typeof parsed === "object" && parsed !== null
    ? (parsed as Record<string, unknown>)
    : {};
};

const refreshTokenOf = (body: string, contentType: string | undefined) => {
  const fields = formFields(body, contentType);
  return fields.grant_type === "refresh_token" &&
    typeof fields.refresh_token === "string"
    ? fields.refresh_token
    : undefined;
};

const forward = Effect.fn("emulator.forward")(function* (
  upstream: string,
  path: string,
  request: IncomingMessage,
  body: string | undefined
) {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string" && name !== "host") {
      headers[name] = value;
    }
  }
  // Only the path and query come from the request; the origin is fixed.
  const response = yield* HttpClient.execute(
    HttpClientRequest.make(request.method as "GET")(`${upstream}${path}`).pipe(
      HttpClientRequest.setHeaders(headers),
      body === undefined
        ? (outgoing) => outgoing
        : HttpClientRequest.bodyText(
            body,
            request.headers["content-type"] ?? "text/plain"
          )
    )
  );
  return {
    body: yield* response.text,
    // fetch already decoded the body, and node:http sets its length. Each
    // cookie keeps a Set-Cookie header of its own.
    headers: [
      ...Object.entries(response.headers).filter(
        ([name]) =>
          !["content-encoding", "content-length", "set-cookie"].includes(name)
      ),
      ...Cookies.toSetCookieHeaders(response.cookies).map(
        (cookie): [string, string] => ["set-cookie", cookie]
      ),
    ],
    status: response.status,
  } satisfies Forwarded;
});

/** A request's whole body, or undefined when it has none. */
const readBody = (request: IncomingMessage) =>
  Effect.callback<string | undefined, Error>((resume) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.once("error", (error) => resume(Effect.fail(error)));
    request.once("end", () =>
      resume(
        Effect.succeed(
          chunks.length ? Buffer.concat(chunks).toString() : undefined
        )
      )
    );
  });

/** Listens on `host`; undefined where the host has no IPv6. */
const listen = (
  handle: RequestListener,
  port: number,
  host: string
): Effect.Effect<Server | undefined, NodeJS.ErrnoException, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.callback<Server | undefined, NodeJS.ErrnoException>((resume) => {
      const server = createServer(handle);
      server.once("error", (error: NodeJS.ErrnoException) =>
        resume(
          host === "::1" && error.code === "EAFNOSUPPORT"
            ? Effect.succeed(undefined)
            : Effect.fail(error)
        )
      );
      server.listen(port, host, () => resume(Effect.succeed(server)));
    }),
    (server) =>
      server === undefined
        ? Effect.void
        : Effect.callback<void>((resume) => {
            server.closeAllConnections();
            server.close(() => resume(Effect.void));
          })
  );

export class EmulatorStartFailed extends Data.TaggedError(
  "EmulatorStartFailed"
)<{ readonly cause: unknown; readonly message: string }> {}

/**
 * Runs the emulator behind its refresh-grace proxy until the scope closes.
 * `dev` pins the dev user and the signing key, so both outlive a restart;
 * without it (the E2E stack) every start is a fresh emulator.
 */
export const startEmulator = Effect.fn("startEmulator")(
  function* (
    ports: StackPorts,
    dev?: ReturnType<typeof emulatorDevIdentity>,
    publicOrigin?: string
  ) {
    const upstream = `http://localhost:${ports.emulatorUpstream}`;
    // Hosted AuthKit asks for the password after the email, and its tokens
    // name api.workos.com as the issuer; the emulator does both when told to.
    yield* Effect.acquireRelease(
      Effect.tryPromise(() =>
        createEmulator({
          port: ports.emulatorUpstream,
          seed: { ...emulatorSeed(), ...(dev ? { users: [dev.user] } : {}) },
          ...(dev ? { signingKey: dev.signingKey } : {}),
          issuer: "https://api.workos.com",
          interactiveAuth: { password: true },
          allowedRedirectHosts: [
            new URL(APPLE_APP_REDIRECT_URI).host,
            ...(publicOrigin ? [new URL(publicOrigin).host] : []),
          ],
        })
      ),
      (emulator) => Effect.promise(() => emulator.close())
    );
    const replays = new Map<string, Forwarded & { expiresAt: number }>();
    const services = yield* Effect.context<never>();
    const proxy = Effect.fn("emulator.proxy")(function* (
      request: IncomingMessage,
      response: ServerResponse
    ) {
      const body = yield* readBody(request);
      // Keep only the path and query, even for an absolute-form request target.
      const incoming = new URL(request.url ?? "/", upstream);
      const path = `${incoming.pathname}${incoming.search}`;
      const refreshToken =
        incoming.pathname === "/user_management/authenticate" && body
          ? refreshTokenOf(body, request.headers["content-type"])
          : undefined;
      const replay = refreshToken ? replays.get(refreshToken) : undefined;
      const now = yield* Clock.currentTimeMillis;
      const forwarded =
        replay && replay.expiresAt > now
          ? replay
          : yield* forward(upstream, path, request, body);
      if (refreshToken && !replay && forwarded.status === 200) {
        replays.set(refreshToken, {
          ...forwarded,
          expiresAt: now + REFRESH_GRACE_MS,
        });
      }
      response.writeHead(forwarded.status, forwarded.headers);
      response.end(forwarded.body);
    });
    // node:http rather than Bun.serve: the emulator's Hono adapter replaces
    // the global Response, which Bun.serve then rejects.
    const handle: RequestListener = (request, response) => {
      Effect.runForkWith(services)(
        proxy(request, response).pipe(
          Effect.provide(FetchHttpClient.layer),
          // The browser follows the emulator's redirects itself.
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "manual",
          }),
          Effect.catchCause(() =>
            Effect.sync(() => {
              response.writeHead(502);
              response.end();
            })
          )
        )
      );
    };
    // `localhost` resolves to either loopback address depending on the
    // client. Hosts without IPv6 (cloud VMs) only get the IPv4 listener.
    yield* Effect.forEach(["127.0.0.1", "::1"], (host) =>
      listen(handle, ports.emulator, host)
    );
    return { url: stackUrls(ports).emulatorOrigin };
  },
  Effect.mapError(
    (cause) =>
      new EmulatorStartFailed({
        cause,
        message: `The WorkOS emulator didn't start: ${cause instanceof Error ? cause.message : String(cause)}`,
      })
  )
);
