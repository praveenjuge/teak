import { WORKOS_SESSION_ID } from "@teak/shared/workosIds";
import { NotFoundException, WorkOS } from "@workos-inc/node";
import { Effect, Schema } from "effect";
import { readSecret, settings } from "../../services/config";
import { parseWorkosApiBase } from "./workosApi";

// The WorkOS Management API calls Teak makes (Settings' signed-in devices and
// connected apps, account deletion, the hourly failed sign-in report), through
// WorkOS's SDK. The origin is fixed (production, or a loopback emulator); the
// SDK encodes path IDs and refuses redirects, so neither an ID nor a cursor can
// send the key anywhere else. Retries are off: each caller has its own (the
// deletion stage backs off, Settings asks the person to try again).

export interface WorkosEnv {
  WORKOS_API_BASE_URL?: string;
  WORKOS_API_KEY?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;

export const isWorkosApiConfigured = (env: WorkosEnv) =>
  readSecret(env, settings.workosApiKey) !== undefined;

/** A WorkOS API call threw, or no API key is configured. */
export class WorkosCallFailed extends Schema.TaggedError<WorkosCallFailed>()(
  "WorkosCallFailed",
  { cause: Schema.Defect() }
) {}

/** A client for one call, built per call so tests can fake fetch. */
const workosClient = (env: WorkosEnv, timeoutMs: number) => {
  const apiKey = readSecret(env, settings.workosApiKey);
  if (!apiKey) {
    throw new Error("workos_api_key_missing");
  }
  const base = parseWorkosApiBase(env.WORKOS_API_BASE_URL);
  return new WorkOS(apiKey, {
    apiHostname: base.hostname,
    https: base.protocol === "https:",
    ...(base.port ? { port: Number(base.port) } : {}),
    timeout: timeoutMs,
    maxRetries: 0,
  });
};

/**
 * One WorkOS call through a fresh client, failing with `WorkosCallFailed`
 * for what it threw (or a missing API key).
 */
export const workosCall = <T>(
  env: WorkosEnv,
  run: (client: WorkOS) => PromiseLike<T>,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Effect.Effect<T, WorkosCallFailed> =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(() => run(workosClient(env, timeoutMs))),
    catch: (cause) => new WorkosCallFailed({ cause }),
  }).pipe(Effect.withSpan("WorkOS.call"));

/** `ignoreNotFound`: what WorkOS no longer has counts as done. */
export const ignoreNotFound = <A, R>(
  call: Effect.Effect<A, WorkosCallFailed, R>
): Effect.Effect<void, WorkosCallFailed, R> =>
  call.pipe(
    Effect.asVoid,
    Effect.catchIf(
      (failed) => failed.cause instanceof NotFoundException,
      () => Effect.void
    )
  );

/** A WorkOS answer Teak won't trust, as a failed call. */
const invalidAnswer = (message: string) =>
  new WorkosCallFailed({ cause: new Error(message) });

export interface WorkosSession {
  createdAt: number;
  expiresAt: number;
  id: string;
  status: "active" | "expired" | "revoked";
  updatedAt?: number;
  userAgent: string | null;
}

/** `listWorkosSessions`: one page of a user's AuthKit sessions, newest first. */
export const workosSessions = Effect.fn("WorkOS.sessions")(function* (
  env: WorkosEnv,
  workosUserId: string,
  options: { after?: string; limit: number }
): Effect.fn.Return<
  { after: string | null; sessions: WorkosSession[] },
  WorkosCallFailed
> {
  const page = yield* workosCall(env, (client) =>
    client.userManagement.listSessions(workosUserId, {
      limit: options.limit,
      after: options.after,
      order: "desc",
    })
  );
  const after = page.listMetadata.after || null;
  if (page.data.length > options.limit || (after && after === options.after)) {
    return yield* invalidAnswer("Device service returned an invalid page.");
  }
  const sessions: WorkosSession[] = [];
  for (const session of page.data) {
    const createdAt = session.createdAt.getTime();
    const expiresAt = session.expiresAt.getTime();
    const updatedAt = session.updatedAt.getTime();
    if (
      session.userId !== workosUserId ||
      !WORKOS_SESSION_ID.test(session.id) ||
      !Number.isFinite(createdAt) ||
      !Number.isFinite(expiresAt)
    ) {
      return yield* invalidAnswer(
        "Device service returned an invalid session."
      );
    }
    sessions.push({
      id: session.id,
      status: session.status as WorkosSession["status"],
      userAgent: session.userAgent ?? null,
      createdAt,
      expiresAt,
      ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
    });
  }
  return { after, sessions };
});

const MAX_APP_PAGES = 20;

/** `findApp`: the WorkOS app the user authorized for a client, if any. */
export const authorizedAppFor = Effect.fn("WorkOS.authorizedApp")(function* (
  env: WorkosEnv,
  workosUserId: string,
  clientId: string
): Effect.fn.Return<string | undefined, WorkosCallFailed> {
  let after: string | undefined;
  let found: string | undefined;
  for (let page = 0; page < MAX_APP_PAGES; page++) {
    const pageAfter = after;
    const result = yield* workosCall(env, (client) =>
      client.userManagement.listAuthorizedApplications(workosUserId, {
        after: pageAfter,
        limit: 100,
      })
    );
    for (const { application } of result.data) {
      if (application.clientId === clientId) {
        if (found && found !== application.id) {
          return yield* invalidAnswer("Ambiguous provider application");
        }
        found = application.id;
      }
    }
    const next = result.listMetadata.after;
    if (!next) {
      return found;
    }
    if (next === after) {
      return yield* invalidAnswer("workos_authorized_apps_cursor_invalid");
    }
    after = next;
  }
  return yield* invalidAnswer("Provider application pagination limit");
});
