import { API_IDEMPOTENCY_KEY_TTL_MS } from "@teak/shared/constants";
import { sha256Hex } from "@teak/shared/files/hash";
import { Effect, Schema } from "effect";
import {
  asGlobalFailure,
  type GlobalDatabaseFailed,
} from "../../../services/globalDatabase";
import { runRejectingAsThrown } from "../../background/causeMessage";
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

/** The `api_idempotency_keys` columns a request reads back. */
const KeyRow = Schema.Struct({
  expires_at: Schema.Number,
  id: Schema.String,
  method: Schema.String,
  path: Schema.String,
  request_hash: Schema.String,
  // Any value, a stored `null` as the JSON text `null`.
  response_body: Schema.fromJsonString(Schema.Unknown),
  response_status: Schema.Number,
  state: Schema.Literals(["pending", "completed"]),
});
const decodeKeyRows = Schema.decodeUnknownEffect(Schema.Array(KeyRow));

/** `response_body` as stored: JSON text, `null` included. */
const bodyText = (value: unknown) => JSON.stringify(value ?? null);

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

const recordFor = ({ sql }: GlobalDb, userId: string, keyHash: string) =>
  asGlobalFailure(
    sql`SELECT * FROM api_idempotency_keys WHERE user_id = ${userId} AND key_hash = ${keyHash} LIMIT 1`.pipe(
      Effect.flatMap(decodeKeyRows),
      Effect.map((rows) => rows[0])
    )
  );

/** `beginIdempotencyRequestForUser`: a reservation, or the answer to give. */
const begin = Effect.fn("idempotency.begin")(function* (
  db: GlobalDb,
  args: { keyHash: string; path: string; requestHash: string; userId: string }
) {
  const now = Date.now();
  const existing = yield* recordFor(db, args.userId, args.keyHash);
  if (existing && existing.expires_at > now) {
    if (
      existing.method !== "POST" ||
      existing.path !== args.path ||
      existing.request_hash !== args.requestHash
    ) {
      return conflict(
        409,
        "CONFLICT",
        "Idempotency-Key was already used with a different request"
      ) as Reservation | V1Answer;
    }
    if (existing.state === "completed") {
      return { status: existing.response_status, body: existing.response_body };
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
    request_hash: args.requestHash,
    state: "pending",
    lease_token: leaseToken,
    response_status: 0,
    response_body: bodyText(null),
    expires_at:
      now + Math.min(API_IDEMPOTENCY_KEY_TTL_MS, IDEMPOTENCY_PENDING_LEASE_MS),
    updated_at: now,
  };
  const { sql } = db;
  // A request of the same key racing this one takes the key first or finds
  // it taken: either way only one reservation holds it.
  const claimed = yield* asGlobalFailure(
    existing
      ? sql`UPDATE api_idempotency_keys SET ${sql.update(pending)} WHERE id = ${existing.id} AND expires_at <= ${now} RETURNING id`
      : sql`INSERT INTO api_idempotency_keys ${sql.insert({
          ...pending,
          id: newDocumentId(),
          creation_time: now,
          user_id: args.userId,
          key_hash: args.keyHash,
          created_at: now,
        })} ON CONFLICT DO NOTHING RETURNING id`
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

const holdsLease = (
  { sql }: GlobalDb,
  userId: string,
  reservation: Reservation
) =>
  sql`user_id = ${userId} AND key_hash = ${reservation.keyHash} AND request_hash = ${reservation.requestHash} AND state = 'pending' AND lease_token = ${reservation.leaseToken}`;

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
          : asGlobalFailure(
              db.sql`DELETE FROM api_idempotency_keys WHERE ${holdsLease(db, args.userId, reservation)}`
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
    yield* asGlobalFailure(
      db.sql`UPDATE api_idempotency_keys SET ${db.sql.update({
        state: "completed",
        lease_token: null,
        response_status: 200,
        response_body: bodyText(body),
        expires_at: now + API_IDEMPOTENCY_KEY_TTL_MS,
        updated_at: now,
      })} WHERE ${holdsLease(db, args.userId, reservation)}`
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
