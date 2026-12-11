import {
  CURRENT_VECTOR_SHARD,
  EMBED_UPSERT_MAX_ITEMS,
  VECTOR_DELETE_MAX_IDS,
  vectorNamespaceForUser,
} from "@teak/shared/files/embeddings";
import { parseFilesKeyPrefix } from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import {
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  lte,
  or,
  type SQL,
} from "drizzle-orm";
import { Effect } from "effect";
import { cardEmbeddings, cards, cardTextContents } from "../vault/schema";
import type { WriteContext } from "../writes/context";
import type { AlarmJob, AlarmReadContext } from "./alarm";
import { causeMessage, runRejectingAsThrown } from "./causeMessage";
import type { BackgroundContext, BackgroundEnv } from "./context";
import { callCoreOp, isCoreConfigured } from "./core";
import { buildEmbeddingText, embeddingHash } from "./embeddingText";

// Search by meaning's ledger, kept up by the vault's alarm. A card write marks
// its ledger row due 30 s out (`markCardForEmbedding`) or tombstones it
// (`tombstoneCardEmbedding`); when the alarm fires, this job claims the due
// rows (64 at most, leased for 10 minutes), embeds their text 32 to an
// `embed-upsert` on the Core Worker, and records each result only if the row is
// still due at the time it read, so an older job never marks a newer edit done.
// Unchanged text (the same hash) settles without a call. Failures back off (30
// s doubling) five times, then keep `attempts` and `lastError` for the
// backfill. Tombstoned vectors are deleted, retried the same way.

type EmbeddingRow = Doc<"cardEmbeddings">;
type CardDoc = Doc<"cards">;

const EMBED_DEBOUNCE_MS = 30_000;
const MAX_EMBED_ATTEMPTS = 5;
const MAX_VECTOR_DELETE_ATTEMPTS = 5;
const EMBED_CLAIM_MAX_CARDS = EMBED_UPSERT_MAX_ITEMS * 2;
const EMBED_CLAIM_LEASE_MS = 10 * 60_000;
/** A tombstone whose deletes ran out waits for the weekly ledger sweep. */
const PARKED_DELETE_MS = 7 * 24 * 60 * 60 * 1000;

const rows = (
  ctx: Pick<WriteContext, "docs">,
  where: SQL | undefined,
  limit: number
) =>
  ctx.docs.decode<EmbeddingRow>(
    cardEmbeddings,
    ctx.docs
      .select(cardEmbeddings)
      .where(where)
      .orderBy(asc(cardEmbeddings.dueAt), asc(cardEmbeddings.creationTime))
      .limit(limit)
      .values()
  );

const rowFor = (ctx: Pick<WriteContext, "docs">, cardId: string) =>
  rows(ctx, eq(cardEmbeddings.cardId, cardId), 1)[0] ?? null;

/** The user's vector namespace (`userVectorNamespace`). */
const namespaceFor = (env: BackgroundEnv, userId: string) =>
  vectorNamespaceForUser(`${parseFilesKeyPrefix(env.R2_KEY_PREFIX)}${userId}`);

/** Rows due to be embedded by `at`, not leased, not tombstoned. */
const dueRows = (ctx: Pick<WriteContext, "docs">, at: number, limit: number) =>
  rows(
    ctx,
    and(
      isNotNull(cardEmbeddings.dueAt),
      lte(cardEmbeddings.dueAt, at),
      isNull(cardEmbeddings.pendingVectorDeleteAt),
      or(isNull(cardEmbeddings.leaseUntil), lte(cardEmbeddings.leaseUntil, at))
    ),
    limit
  );

/** Tombstones whose delete is due (`leaseUntil` holds a retry's wait). */
const dueTombstones = (ctx: Pick<WriteContext, "docs">, at: number) =>
  rows(
    ctx,
    and(
      isNotNull(cardEmbeddings.pendingVectorDeleteAt),
      or(isNull(cardEmbeddings.leaseUntil), lte(cardEmbeddings.leaseUntil, at))
    ),
    VECTOR_DELETE_MAX_IDS
  );

interface Claimed {
  cardId: string;
  dueAt: number | undefined;
  embeddedAt?: number;
  hash?: string;
  namespace?: string;
  shard?: number;
  text: string;
  type: CardDoc["type"];
  userId: string;
}

/** The card's extracted text and first transcript part (`loadForEmbedding`). */
const textOf = (ctx: WriteContext, card: CardDoc) => {
  const texts = ctx.docs.decode<Doc<"cardTextContents">>(
    cardTextContents,
    ctx.docs
      .select(cardTextContents)
      .where(eq(cardTextContents.cardId, card._id))
      .orderBy(asc(cardTextContents.creationTime), asc(cardTextContents.id))
      .limit(33)
      .values()
  );
  const isArticle = card.article?.status === "ready";
  const extracted = card.hasExtractedText
    ? texts.find((row) => row.kind === (isArticle ? "article" : "document"))
    : undefined;
  const transcript =
    card.aiTranscriptCharCount === undefined
      ? undefined
      : texts
          .filter((row) => row.kind === "transcript")
          .sort((left, right) => (left.part ?? 0) - (right.part ?? 0))[0]?.text;
  return buildEmbeddingText(
    { ...card, aiTranscript: transcript },
    extracted?.text,
    extracted?.kind === "article" ? "article" : undefined
  );
};

/** `claimDueEmbeddings` + `loadForEmbedding`, for the vault's due rows. */
const claimDue = (ctx: WriteContext): Claimed[] => {
  if (ctx.account.deleting) {
    // The deletion removes the ledger; hold its rows off until then.
    for (const row of dueRows(ctx, ctx.now + 1000, EMBED_CLAIM_MAX_CARDS)) {
      ctx.docs.patch(cardEmbeddings, row._id, {
        leaseUntil: ctx.now + EMBED_CLAIM_LEASE_MS,
      });
    }
    return [];
  }
  const claimed: Claimed[] = [];
  for (const row of dueRows(ctx, ctx.now + 1000, EMBED_CLAIM_MAX_CARDS)) {
    ctx.docs.patch(cardEmbeddings, row._id, {
      leaseUntil: ctx.now + EMBED_CLAIM_LEASE_MS,
    });
    const card = ctx.docs.get<CardDoc>(cards, row.cardId);
    if (!card) {
      // Settled as gone when its result is recorded.
      claimed.push({
        cardId: row.cardId,
        dueAt: row.dueAt,
        shard: row.shard,
        text: "",
        type: "text",
        userId: ctx.teakUserId,
      });
      continue;
    }
    claimed.push({
      cardId: row.cardId,
      dueAt: row.dueAt,
      embeddedAt: row.embeddedAt,
      hash: row.hash,
      namespace: row.namespace,
      shard: row.shard,
      text: textOf(ctx, card),
      type: card.type,
      userId: ctx.teakUserId,
    });
  }
  return claimed;
};

/**
 * `handOffStaleJob`: the row moved on while the job ran. If the job wrote
 * a vector, the stored hash no longer says what the index holds: forget it
 * so the next job embeds for real.
 */
const handOffStale = (
  ctx: WriteContext,
  row: EmbeddingRow,
  wroteVector: boolean
) => {
  ctx.docs.patch(cardEmbeddings, row._id, {
    leaseUntil: undefined,
    ...(wroteVector ? { dueAt: row.dueAt ?? ctx.now, hash: undefined } : {}),
  });
};

/** `recordEmbedded`: settles a row whose job finished. */
const recordEmbedded = (
  ctx: WriteContext,
  args: {
    cardId: string;
    expectedDueAt: number | undefined;
    hash?: string;
    namespace?: string;
    shard?: number;
  }
) => {
  const row = rowFor(ctx, args.cardId);
  const card = ctx.docs.get<CardDoc>(cards, args.cardId);
  if (!(row && card) || row.pendingVectorDeleteAt !== undefined) {
    if (row && !card && row.pendingVectorDeleteAt === undefined) {
      // The card went while it was embedded: delete what was written.
      const shard = args.shard ?? row.shard;
      if (shard === undefined) {
        ctx.docs.delete(cardEmbeddings, row._id);
      } else {
        ctx.docs.patch(cardEmbeddings, row._id, {
          dueAt: undefined,
          leaseUntil: undefined,
          namespace: args.namespace ?? row.namespace,
          pendingVectorDeleteAt: ctx.now,
          shard,
        });
      }
    } else if (args.hash !== undefined && args.shard !== undefined) {
      // This job wrote a vector the ledger no longer accounts for: a card
      // deleted mid-upsert (its unsharded row went with it) or a tombstone
      // without a shard. A tombstone with the shard deletes it.
      if (row) {
        if (row.shard === undefined) {
          ctx.docs.patch(cardEmbeddings, row._id, { shard: args.shard });
        }
      } else {
        ctx.docs.insert(cardEmbeddings, {
          cardId: args.cardId,
          pendingVectorDeleteAt: ctx.now,
          shard: args.shard,
        });
      }
    }
    return;
  }
  if (row.dueAt !== args.expectedDueAt) {
    handOffStale(ctx, row, args.hash !== undefined);
    return;
  }
  ctx.docs.patch(cardEmbeddings, row._id, {
    attempts: undefined,
    dueAt: undefined,
    embeddedAt: args.hash === undefined ? undefined : ctx.now,
    hash: args.hash,
    lastError: undefined,
    leaseUntil: undefined,
    namespace: args.namespace ?? row.namespace,
    shard: args.shard ?? row.shard,
  });
};

/** `recordEmbedFailures`: back off, or give up after five tries. */
const recordFailures = (ctx: WriteContext, items: Claimed[], error: string) => {
  for (const item of items) {
    const row = rowFor(ctx, item.cardId);
    if (!row) {
      continue;
    }
    if (row.dueAt !== item.dueAt) {
      handOffStale(ctx, row, false);
      continue;
    }
    const attempts = (row.attempts ?? 0) + 1;
    const lastError = error.slice(0, 200);
    ctx.docs.patch(cardEmbeddings, row._id, {
      attempts,
      dueAt:
        attempts >= MAX_EMBED_ATTEMPTS
          ? undefined
          : ctx.now + EMBED_DEBOUNCE_MS * 2 ** attempts,
      lastError,
      leaseUntil: undefined,
    });
  }
};

/** A Promise from code that isn't on Effect yet, failing with what it threw. */
const attempt = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(run),
    catch: (e) => e,
  });

const deleteVectorIds = Effect.fnUntraced(function* (
  env: BackgroundEnv,
  shard: number,
  ids: string[]
) {
  for (let start = 0; start < ids.length; start += VECTOR_DELETE_MAX_IDS) {
    const outcome = yield* attempt(() =>
      callCoreOp(
        env,
        (core) =>
          core.vectorDelete({
            ids: ids.slice(start, start + VECTOR_DELETE_MAX_IDS),
            shard,
          }),
        { timeoutMs: 30_000 }
      )
    );
    if (outcome.kind !== "ok") {
      return yield* Effect.fail(new Error(`vector_delete_${outcome.code}`));
    }
  }
});

/** `embedDue`: embeds the vault's due cards. */
export const dueCardsEmbedding = Effect.fn("dueCardsEmbedding")(function* (
  bg: BackgroundContext
) {
  const claimed = yield* bg.writing(claimDue);
  const toEmbed: { hash: string; item: Claimed }[] = [];
  for (const item of claimed) {
    yield* Effect.gen(function* () {
      if (!item.text) {
        // Nothing to embed: drop a vector it had, and settle.
        if (item.embeddedAt !== undefined && item.shard !== undefined) {
          yield* deleteVectorIds(bg.env, item.shard, [item.cardId]);
        }
        yield* bg.writing((ctx) => {
          recordEmbedded(ctx, {
            cardId: item.cardId,
            expectedDueAt: item.dueAt,
          });
        });
        return;
      }
      const text = item.text;
      const hash = yield* attempt(() => embeddingHash(text, item.type));
      if (hash !== item.hash) {
        toEmbed.push({ hash, item });
        return;
      }
      yield* bg.writing((ctx) => {
        recordEmbedded(ctx, {
          cardId: item.cardId,
          expectedDueAt: item.dueAt,
          hash,
          namespace: item.namespace,
          shard: item.shard,
        });
      });
    }).pipe(
      Effect.catchCause((cause) =>
        bg.writing((ctx) => {
          recordFailures(ctx, [item], causeMessage(cause));
        })
      )
    );
  }
  const namespace = namespaceFor(bg.env, bg.teakUserId);
  for (let start = 0; start < toEmbed.length; start += EMBED_UPSERT_MAX_ITEMS) {
    const batch = toEmbed.slice(start, start + EMBED_UPSERT_MAX_ITEMS);
    yield* Effect.gen(function* () {
      if (!namespace) {
        return yield* Effect.fail(new Error("vector_namespace_invalid"));
      }
      const outcome = yield* attempt(() =>
        callCoreOp(
          bg.env,
          (core) =>
            core.embedUpsert({
              items: batch.map(({ item }) => ({
                id: item.cardId,
                text: item.text,
                type: item.type,
              })),
              namespace,
              shard: CURRENT_VECTOR_SHARD,
            }),
          { timeoutMs: 60_000 }
        )
      );
      if (outcome.kind !== "ok") {
        return yield* Effect.fail(new Error(`embed_upsert_${outcome.code}`));
      }
      yield* bg.writing((ctx) => {
        for (const { hash, item } of batch) {
          recordEmbedded(ctx, {
            cardId: item.cardId,
            expectedDueAt: item.dueAt,
            hash,
            namespace,
            shard: CURRENT_VECTOR_SHARD,
          });
        }
      });
    }).pipe(
      Effect.catchCause((cause) => {
        const message = causeMessage(cause);
        // Vectorize rate-limiting a write is expected under load.
        const logged = message.includes(":RATE_LIMITED:")
          ? Effect.logInfo("[embedding] card embed failed")
          : Effect.logWarning("[embedding] card embed failed");
        return logged.pipe(
          Effect.annotateLogs({ cards: batch.length, message }),
          Effect.andThen(
            bg.writing((ctx) => {
              recordFailures(
                ctx,
                batch.map(({ item }) => item),
                message
              );
            })
          )
        );
      })
    );
  }
});

/** `dueCardsEmbedding` as a Promise. */
export const embedDueCards = (bg: BackgroundContext): Promise<void> =>
  runRejectingAsThrown(dueCardsEmbedding(bg));

/** `deleteVectors`: deletes tombstoned vectors, then forgets their rows. */
export const tombstonedVectorsDeletion = Effect.fn("tombstonedVectorsDeletion")(
  function* (bg: BackgroundContext) {
    const tombstones = yield* bg.writing((ctx) => dueTombstones(ctx, ctx.now));
    const byShard = new Map<number, EmbeddingRow[]>();
    for (const row of tombstones) {
      if (row.shard === undefined) {
        continue;
      }
      byShard.set(row.shard, [...(byShard.get(row.shard) ?? []), row]);
    }
    for (const [shard, group] of byShard) {
      yield* deleteVectorIds(
        bg.env,
        shard,
        group.map((row) => row.cardId)
      ).pipe(
        Effect.andThen(
          bg.writing((ctx) => {
            for (const row of group) {
              ctx.docs.delete(cardEmbeddings, row._id);
            }
          })
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("[embedding] vector delete failed").pipe(
            Effect.annotateLogs({ message: causeMessage(cause) }),
            Effect.andThen(
              bg.writing((ctx) => {
                for (const row of group) {
                  const attempts = (row.attempts ?? 0) + 1;
                  ctx.docs.patch(cardEmbeddings, row._id, {
                    attempts,
                    leaseUntil:
                      ctx.now +
                      (attempts >= MAX_VECTOR_DELETE_ATTEMPTS
                        ? PARKED_DELETE_MS
                        : EMBED_DEBOUNCE_MS * 2 ** attempts),
                  });
                }
              })
            )
          )
        )
      );
    }
    // A tombstone with no shard holds no vector.
    yield* bg.writing((ctx) => {
      for (const row of tombstones) {
        if (row.shard === undefined) {
          ctx.docs.delete(cardEmbeddings, row._id);
        }
      }
    });
  }
);

/** `tombstonedVectorsDeletion` as a Promise. */
export const deleteTombstonedVectors = (bg: BackgroundContext): Promise<void> =>
  runRejectingAsThrown(tombstonedVectorsDeletion(bg));

/** When the ledger next needs the alarm. */
const nextEmbeddingAt = (ctx: AlarmReadContext): number | null => {
  if (!isCoreConfigured(ctx.env)) {
    return null;
  }
  const [due] = rows(
    ctx,
    and(
      isNotNull(cardEmbeddings.dueAt),
      isNull(cardEmbeddings.pendingVectorDeleteAt)
    ),
    1
  );
  const tombstone = rows(
    ctx,
    isNotNull(cardEmbeddings.pendingVectorDeleteAt),
    1
  )[0];
  const times = [
    due ? Math.max(due.dueAt ?? 0, due.leaseUntil ?? 0) : null,
    tombstone
      ? (tombstone.leaseUntil ?? tombstone.pendingVectorDeleteAt ?? 0)
      : null,
  ].filter((at): at is number => at !== null);
  return times.length > 0 ? Math.min(...times) : null;
};

/** The ledger's alarm job; it does nothing without a Core Worker. */
export const EMBEDDING_ALARM_JOB: AlarmJob = {
  name: "embeddings",
  nextAt: nextEmbeddingAt,
  run: (bg) =>
    isCoreConfigured(bg.env)
      ? Effect.andThen(dueCardsEmbedding(bg), tombstonedVectorsDeletion(bg))
      : Effect.void,
};
