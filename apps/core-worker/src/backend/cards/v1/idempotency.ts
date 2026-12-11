import { API_IDEMPOTENCY_KEY_TTL_MS } from "@teak/shared/constants";
import { sha256Hex } from "@teak/shared/files/hash";
import { and, eq, lte, sql } from "drizzle-orm";
import { Effect } from "effect";
import {
  type GlobalDatabaseFailed,
  onGlobal,
} from "../../../services/globalDatabase";
import { runRejectingAsThrown } from "../../background/causeMessage";
import { apiIdempotencyKeys } from "../../global/schema";
import type { GlobalDb } from "../../reads/context";
import type { V1Answer } from "../../reads/v1/envelope";
import { newDocumentId } from "../../writes/store";
import { parseOptionalString } from "./payloads";

// `Idempotency-Key` on POST /v1/cards and /v1/cards/bulk
// (`publicApi/http/idempotency.ts` and `idempotency.ts`), in D1
// `api_idempotency_keys`: a repeat of a finished request replays its answer,
// one still running answers 409 IN_PROGRESS, a key reused for another request
// answers 409 CONFLICT, and a failure before the write commits frees the key.

/** The paths keys were first stored under; they never change. */
const IDEMPOTENCY_NAMESPACES = {
  bulkCards: "/v1/cards/bulk",
  createCard: "/v1/cards",
} as const;

export type IdempotentOperation = keyof typeof IDEMPOTENCY_NAMESPACES;

/** How long a pending reservation holds its key. */
const IDEMPOTENCY_PENDING_LEASE_MS = 10 * 60 * 1000;

type KeyRow = typeof apiIdempotencyKeys.$inferSelect;

/**
 * Any value for `response_body`, which keeps a stored `null` as the
 * JSON text `null` (Drizzle would write SQL NULL into the NOT NULL column).
 */
const anyValue = (value: unknown) =>
  value === null || value === undefined ? sql`'null'` : value;

interface Reservation {
  keyHash: string;
  leaseToken: string;
  requestHash: string;
}

const conflict = (status: 409, code: string, error: string, retry = false) => ({
  status,
  body: { code, error },
  ...(retry ? { headers: { "Retry-After": "1" } } : {}),
});

const recordFor = (db: GlobalDb, userId: string, keyHash: string) =>
  onGlobal(db, (global) =>
    global
      .select()
      .from(apiIdempotencyKeys)
      .where(
        and(
          eq(apiIdempotencyKeys.userId, userId),
          eq(apiIdempotencyKeys.keyHash, keyHash)
        )
      )
      .limit(1)
  ).pipe(Effect.map((rows) => rows[0] as KeyRow | undefined));

/** `beginIdempotencyRequestForUser`: a reservation, or the answer to give. */
const begin = Effect.fn("idempotency.begin")(function* (
  db: GlobalDb,
  args: { keyHash: string; path: string; requestHash: string; userId: string }
) {
  const now = Date.now();
  const existing = yield* recordFor(db, args.userId, args.keyHash);
  if (existing && existing.expiresAt > now) {
    if (
      existing.method !== "POST" ||
      existing.path !== args.path ||
      existing.requestHash !== args.requestHash
    ) {
      return conflict(
        409,
        "CONFLICT",
        "Idempotency-Key was already used with a different request"
      ) as Reservation | V1Answer;
    }
    if (existing.state === "completed") {
      return { status: existing.responseStatus, body: existing.responseBody };
    }
    return conflict(
      409,
      "IN_PROGRESS",
      "Idempotency-Key is already being processed; retry shortly",
      true
    );
  }
  const leaseToken = crypto.randomUUID();
  const pending = {
    method: "POST",
    path: args.path,
    requestHash: args.requestHash,
    state: "pending" as const,
    leaseToken,
    responseStatus: 0,
    responseBody: anyValue(null),
    expiresAt:
      now + Math.min(API_IDEMPOTENCY_KEY_TTL_MS, IDEMPOTENCY_PENDING_LEASE_MS),
    updatedAt: now,
  };
  // A request of the same key racing this one takes the key first or finds
  // it taken: either way only one reservation holds it.
  const claimed = yield* onGlobal(db, (global) =>
    existing
      ? global
          .update(apiIdempotencyKeys)
          .set(pending)
          .where(
            and(
              eq(apiIdempotencyKeys.id, existing.id),
              lte(apiIdempotencyKeys.expiresAt, now)
            )
          )
          .returning({ id: apiIdempotencyKeys.id })
      : global
          .insert(apiIdempotencyKeys)
          .values({
            ...pending,
            id: newDocumentId(),
            creationTime: now,
            userId: args.userId,
            keyHash: args.keyHash,
            createdAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: apiIdempotencyKeys.id })
  );
  if (claimed.length === 0) {
    return conflict(
      409,
      "IN_PROGRESS",
      "Idempotency-Key is already being processed; retry shortly",
      true
    );
  }
  return { keyHash: args.keyHash, leaseToken, requestHash: args.requestHash };
});

const holdsLease = (userId: string, reservation: Reservation) =>
  and(
    eq(apiIdempotencyKeys.userId, userId),
    eq(apiIdempotencyKeys.keyHash, reservation.keyHash),
    eq(apiIdempotencyKeys.requestHash, reservation.requestHash),
    eq(apiIdempotencyKeys.state, "pending"),
    eq(apiIdempotencyKeys.leaseToken, reservation.leaseToken)
  );

/**
 * Runs a write under the request's `Idempotency-Key`, when it has one. `run`
 * answers the request's body and calls `committed` once its write is in; a
 * failure before that frees the key for a retry, one after it keeps the key,
 * so a retry can't save the card twice.
 */
export const idempotently = <A, E>(
  db: GlobalDb,
  args: {
    idempotencyKey: string | null;
    operation: IdempotentOperation;
    requestBody: unknown;
    userId: string;
  },
  run: (committed: () => void) => Effect.Effect<A, E>
): Effect.Effect<V1Answer, E | GlobalDatabaseFailed> =>
  Effect.gen(function* () {
    const key = parseOptionalString(args.idempotencyKey);
    if (!key) {
      const body: unknown = yield* run(() => undefined);
      return { status: 200, body };
    }
    const path = IDEMPOTENCY_NAMESPACES[args.operation];
    const [keyHash, requestHash] = yield* Effect.promise(() =>
      Promise.all([
        sha256Hex(`${args.userId}:${key}`),
        sha256Hex(
          JSON.stringify({ body: args.requestBody, method: "POST", path })
        ),
      ])
    );
    const reservation = yield* begin(db, {
      keyHash,
      path,
      requestHash,
      userId: args.userId,
    });
    if (!("leaseToken" in reservation)) {
      return reservation;
    }
    let committed = false;
    const body: unknown = yield* run(() => {
      committed = true;
    }).pipe(
      Effect.onError(() =>
        committed
          ? Effect.void
          : onGlobal(db, (global) =>
              global
                .delete(apiIdempotencyKeys)
                .where(holdsLease(args.userId, reservation))
            ).pipe(
              Effect.catch((release) =>
                Effect.logError("[idempotency] Release failed", {
                  error: release.cause,
                })
              )
            )
      )
    );
    const now = Date.now();
    yield* onGlobal(db, (global) =>
      global
        .update(apiIdempotencyKeys)
        .set({
          state: "completed",
          leaseToken: null,
          responseStatus: 200,
          responseBody: anyValue(body),
          expiresAt: now + API_IDEMPOTENCY_KEY_TTL_MS,
          updatedAt: now,
        })
        .where(holdsLease(args.userId, reservation))
    ).pipe(
      Effect.catch((failed) =>
        Effect.logError("[idempotency] Completion failed", {
          error: failed.cause,
        })
      )
    );
    return { status: 200, body };
  }).pipe(Effect.withSpan("idempotently"));

/** `idempotently` for a Promise-returning `run`, as a Promise. */
export const respondIdempotently = (
  db: GlobalDb,
  args: Parameters<typeof idempotently>[1],
  run: (committed: () => void) => PromiseLike<unknown>
): Promise<V1Answer> =>
  runRejectingAsThrown(
    idempotently(db, args, (committed) =>
      Effect.tryPromise({
        try: () => run(committed),
        catch: (error): unknown => error,
      })
    )
  );
