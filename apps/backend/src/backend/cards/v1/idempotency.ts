import { API_IDEMPOTENCY_KEY_TTL_MS } from "@teak/shared/constants";
import { Clock, Effect, Schema } from "effect";
import { sha256Hex } from "../../../services/crypto";
import type { VaultDb } from "../../reads/context";
import type { V1Answer } from "../../reads/v1/envelope";
import { readMeta, writeMeta } from "../../vault/meta";
import { vaultRun } from "../../vault/vaultSql";
import type { WriteContext } from "../../writes/context";
import {
  type PrepareContext,
  vaultWrite,
  type WriteStores,
} from "../../writes/run";
import { parseOptionalString } from "./payloads";

// `Idempotency-Key` on POST /v1/cards and /v1/cards/bulk. The transaction that
// saves the cards keeps the key, so the two are there together or not at all: a
// repeat replays its answer, and a request that saved nothing leaves its key
// free.

/** The paths keys were first stored under; they never change. */
const IDEMPOTENCY_NAMESPACES = {
  bulkCards: "/v1/cards/bulk",
  createCard: "/v1/cards",
} as const;

export type IdempotentOperation = keyof typeof IDEMPOTENCY_NAMESPACES;

type Vault = Pick<VaultDb, "sql">;

const KEY_PREFIX = "idempotency:";
/** The first key past every one with the prefix (";" follows ":"). */
const KEY_PREFIX_END = "idempotency;";

const Kept = Schema.fromJsonString(
  Schema.Struct({
    /** The answer sent; none if the request ended before it was worded. */
    answer: Schema.optional(Schema.Unknown),
    expiresAt: Schema.Number,
    /** What the write did, from which the answer can be worded again. */
    outcome: Schema.Unknown,
    path: Schema.String,
    requestHash: Schema.String,
  })
);
type Kept = typeof Kept.Type;
const decodeKept = Schema.decodeUnknownEffect(Kept);

const readKept = Effect.fnUntraced(function* (vault: Vault, key: string) {
  const text = yield* readMeta(vault, key);
  return text === undefined ? null : yield* Effect.orDie(decodeKept(text));
});

/** Expired keys go; `vault_meta` holds them with the vault's other facts. */
export const dropExpiredKeys = (vault: Vault, now: number) =>
  Effect.asVoid(
    vaultRun(
      vault.sql`DELETE FROM vault_meta WHERE key >= ${KEY_PREFIX} AND key < ${KEY_PREFIX_END} AND json_extract(value, '$.expiresAt') <= ${now}`
    )
  );

/** Every key goes, with the account whose cards their answers hold. */
export const forgetKeys = (vault: Vault) =>
  Effect.asVoid(
    vaultRun(
      vault.sql`DELETE FROM vault_meta WHERE key >= ${KEY_PREFIX} AND key < ${KEY_PREFIX_END}`
    )
  );

/**
 * The keyed requests each vault is running, by key, with what they ask. In
 * memory, as the work itself is: a vault that restarts forgets both.
 */
const running = new WeakMap<Vault, Map<string, string>>();

const runningIn = (vault: Vault) => {
  let requests = running.get(vault);
  if (!requests) {
    requests = new Map();
    running.set(vault, requests);
  }
  return requests;
};

const CONFLICT: V1Answer = {
  status: 409,
  body: {
    code: "CONFLICT",
    error: "Idempotency-Key was already used with a different request",
  },
};

const IN_PROGRESS: V1Answer = {
  status: 409,
  body: {
    code: "IN_PROGRESS",
    error: "Idempotency-Key is already being processed; retry shortly",
  },
  headers: { "Retry-After": "1" },
};

/** Keeps the request's key with what its write did, in that transaction. */
export type KeepKey<Outcome> = (
  ctx: WriteContext,
  outcome: Outcome
) => Effect.Effect<void>;

/**
 * Runs a write under the request's `Idempotency-Key`, when it has one. `work`
 * calls `keep` in the transaction that saves its cards, and `answer` words
 * what it did; a retry after an answer that never went out words it again.
 */
export const idempotently = <Outcome, E, E2>(
  request: {
    idempotencyKey: string | null;
    operation: IdempotentOperation;
    prepare: PrepareContext;
    requestBody: unknown;
    stores: WriteStores;
  },
  work: (keep: KeepKey<Outcome>) => Effect.Effect<Outcome, E>,
  answer: (outcome: Outcome) => Effect.Effect<unknown, E2>
) =>
  Effect.gen(function* () {
    const { prepare, stores } = request;
    const { vault } = stores;
    const idempotencyKey = parseOptionalString(request.idempotencyKey);
    if (!idempotencyKey) {
      const outcome = yield* work(() => Effect.void);
      return { status: 200, body: yield* answer(outcome) } as V1Answer;
    }
    const path = IDEMPOTENCY_NAMESPACES[request.operation];
    const [keyHash, requestHash] = yield* Effect.all([
      sha256Hex(`${prepare.teakUserId}:${idempotencyKey}`),
      sha256Hex(
        JSON.stringify({ body: request.requestBody, method: "POST", path })
      ),
    ]);
    const key = `${KEY_PREFIX}${keyHash}`;
    const kept = (outcome: Outcome, now: number, body?: unknown) =>
      JSON.stringify({
        ...(body === undefined ? {} : { answer: body }),
        expiresAt: now + API_IDEMPOTENCY_KEY_TTL_MS,
        outcome,
        path,
        requestHash,
      } satisfies Kept);
    const keep: KeepKey<Outcome> = (ctx, outcome) =>
      writeMeta(ctx.vault, key, kept(outcome, ctx.now));

    const run = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const known = yield* readKept(vault, key);
      if (known && known.expiresAt > now) {
        if (known.path !== path || known.requestHash !== requestHash) {
          return CONFLICT;
        }
        return {
          status: 200,
          body: known.answer ?? (yield* answer(known.outcome as Outcome)),
        };
      }
      const outcome = yield* work(keep);
      const saved = yield* readKept(vault, key);
      if (!saved || saved.expiresAt <= now) {
        // The cards were there already, so no transaction of its own made them.
        yield* vaultWrite(stores, prepare, (ctx) => keep(ctx, outcome));
      }
      const body = yield* answer(outcome);
      // An update, so a key that has gone with its account stays gone.
      yield* vaultRun(
        vault.sql`UPDATE vault_meta SET value = ${kept(outcome, now, body)} WHERE key = ${key}`
      );
      return { status: 200, body };
    });

    return yield* Effect.suspend(
      (): Effect.Effect<V1Answer, Effect.Error<typeof run>> => {
        const requests = runningIn(vault);
        const other = requests.get(key);
        if (other !== undefined) {
          return Effect.succeed(other === requestHash ? IN_PROGRESS : CONFLICT);
        }
        requests.set(key, requestHash);
        return run.pipe(
          Effect.ensuring(Effect.sync(() => requests.delete(key)))
        );
      }
    );
  }).pipe(Effect.withSpan("idempotently"));
