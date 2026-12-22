import type { Doc } from "@teak/api/appApi/model";
import {
  CURRENT_VECTOR_SHARD,
  EMBED_UPSERT_MAX_ITEMS,
  VECTOR_DELETE_MAX_IDS,
  vectorNamespaceForUser,
} from "@teak/shared/files/embeddings";
import { parseFilesKeyPrefix } from "@teak/shared/files/storage";
import { Effect } from "effect";
import type { Fragment } from "effect/sql/Statement";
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
const PARKED_DELETE_MS = 7 * 24 * 60 * 60 * 1000;

const rows = (
  ctx: Pick<WriteContext, "docs">,
  where: Fragment,
  limit: number
) =>
  ctx.docs.all<EmbeddingRow>(
    cardEmbeddings,
    ctx.docs.sql`WHERE ${where} ORDER BY due_at, creation_time LIMIT ${limit}`
  );

const rowFor = Effect.fnUntraced(function* (
  ctx: Pick<WriteContext, "docs">,
  cardId: string
) {
  return (yield* rows(ctx, ctx.docs.sql`card_id = ${cardId}`, 1))[0] ?? null;
});

const namespaceFor = (env: BackgroundEnv, userId: string) =>
  vectorNamespaceForUser(`${parseFilesKeyPrefix(env.R2_KEY_PREFIX)}${userId}`);

const dueRows = (ctx: Pick<WriteContext, "docs">, at: number, limit: number) =>
  rows(
    ctx,
    ctx.docs
      .sql`due_at IS NOT NULL AND due_at <= ${at} AND pending_vector_delete_at IS NULL AND (lease_until IS NULL OR lease_until <= ${at})`,
    limit
  );

const dueTombstones = (ctx: Pick<WriteContext, "docs">, at: number) =>
  rows(
    ctx,
    ctx.docs
      .sql`pending_vector_delete_at IS NOT NULL AND (lease_until IS NULL OR lease_until <= ${at})`,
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

const textOf = Effect.fnUntraced(function* (ctx: WriteContext, card: CardDoc) {
  const texts = yield* ctx.docs.all<Doc<"cardTextContents">>(
    cardTextContents,
    ctx.docs
      .sql`WHERE card_id = ${card._id} ORDER BY creation_time, id LIMIT 33`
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
});

const claimDue = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<Claimed[]> {
  if (ctx.account.deleting) {
    for (const row of yield* dueRows(
      ctx,
      ctx.now + 1000,
      EMBED_CLAIM_MAX_CARDS
    )) {
      yield* ctx.docs.patch(cardEmbeddings, row._id, {
        leaseUntil: ctx.now + EMBED_CLAIM_LEASE_MS,
      });
    }
    return [];
  }
  const claimed: Claimed[] = [];
  for (const row of yield* dueRows(
    ctx,
    ctx.now + 1000,
    EMBED_CLAIM_MAX_CARDS
  )) {
    yield* ctx.docs.patch(cardEmbeddings, row._id, {
      leaseUntil: ctx.now + EMBED_CLAIM_LEASE_MS,
    });
    const card = yield* ctx.docs.get<CardDoc>(cards, row.cardId);
    if (!card) {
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
      text: yield* textOf(ctx, card),
      type: card.type,
      userId: ctx.teakUserId,
    });
  }
  return claimed;
});

const handOffStale = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: EmbeddingRow,
  wroteVector: boolean
) {
  yield* ctx.docs.patch(cardEmbeddings, row._id, {
    leaseUntil: undefined,
    ...(wroteVector ? { dueAt: row.dueAt ?? ctx.now, hash: undefined } : {}),
  });
});

const recordEmbedded = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    cardId: string;
    expectedDueAt: number | undefined;
    hash?: string;
    namespace?: string;
    shard?: number;
  }
) {
  const row = yield* rowFor(ctx, args.cardId);
  const card = yield* ctx.docs.get<CardDoc>(cards, args.cardId);
  if (!(row && card) || row.pendingVectorDeleteAt !== undefined) {
    if (row && !card && row.pendingVectorDeleteAt === undefined) {
      const shard = args.shard ?? row.shard;
      if (shard === undefined) {
        yield* ctx.docs.delete(cardEmbeddings, row._id);
      } else {
        yield* ctx.docs.patch(cardEmbeddings, row._id, {
          dueAt: undefined,
          leaseUntil: undefined,
          namespace: args.namespace ?? row.namespace,
          pendingVectorDeleteAt: ctx.now,
          shard,
        });
      }
    } else if (args.hash !== undefined && args.shard !== undefined) {
      if (row) {
        if (row.shard === undefined) {
          yield* ctx.docs.patch(cardEmbeddings, row._id, { shard: args.shard });
        }
      } else {
        yield* ctx.docs.insert(cardEmbeddings, {
          cardId: args.cardId,
          pendingVectorDeleteAt: ctx.now,
          shard: args.shard,
        });
      }
    }
    return;
  }
  if (row.dueAt !== args.expectedDueAt) {
    yield* handOffStale(ctx, row, args.hash !== undefined);
    return;
  }
  yield* ctx.docs.patch(cardEmbeddings, row._id, {
    attempts: undefined,
    dueAt: undefined,
    embeddedAt: args.hash === undefined ? undefined : ctx.now,
    hash: args.hash,
    lastError: undefined,
    leaseUntil: undefined,
    namespace: args.namespace ?? row.namespace,
    shard: args.shard ?? row.shard,
  });
});

const recordFailures = Effect.fnUntraced(function* (
  ctx: WriteContext,
  items: Claimed[],
  error: string
) {
  for (const item of items) {
    const row = yield* rowFor(ctx, item.cardId);
    if (!row) {
      continue;
    }
    if (row.dueAt !== item.dueAt) {
      yield* handOffStale(ctx, row, false);
      continue;
    }
    const attempts = (row.attempts ?? 0) + 1;
    const lastError = error.slice(0, 200);
    yield* ctx.docs.patch(cardEmbeddings, row._id, {
      attempts,
      dueAt:
        attempts >= MAX_EMBED_ATTEMPTS
          ? undefined
          : ctx.now + EMBED_DEBOUNCE_MS * 2 ** attempts,
      lastError,
      leaseUntil: undefined,
    });
  }
});

const attempt = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: run,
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

export const dueCardsEmbedding = Effect.fn("dueCardsEmbedding")(function* (
  bg: BackgroundContext
) {
  const claimed = yield* bg.writing(claimDue);
  const toEmbed: { hash: string; item: Claimed }[] = [];
  for (const item of claimed) {
    yield* Effect.gen(function* () {
      if (!item.text) {
        if (item.embeddedAt !== undefined && item.shard !== undefined) {
          yield* deleteVectorIds(bg.env, item.shard, [item.cardId]);
        }
        yield* bg.writing(
          Effect.fnUntraced(function* (ctx) {
            yield* recordEmbedded(ctx, {
              cardId: item.cardId,
              expectedDueAt: item.dueAt,
            });
          })
        );
        return;
      }
      const text = item.text;
      const hash = yield* attempt(() => embeddingHash(text, item.type));
      if (hash !== item.hash) {
        toEmbed.push({ hash, item });
        return;
      }
      yield* bg.writing(
        Effect.fnUntraced(function* (ctx) {
          yield* recordEmbedded(ctx, {
            cardId: item.cardId,
            expectedDueAt: item.dueAt,
            hash,
            namespace: item.namespace,
            shard: item.shard,
          });
        })
      );
    }).pipe(
      Effect.catchCause((cause) =>
        bg.writing(
          Effect.fnUntraced(function* (ctx) {
            yield* recordFailures(ctx, [item], causeMessage(cause));
          })
        )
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
      yield* bg.writing(
        Effect.fnUntraced(function* (ctx) {
          for (const { hash, item } of batch) {
            yield* recordEmbedded(ctx, {
              cardId: item.cardId,
              expectedDueAt: item.dueAt,
              hash,
              namespace,
              shard: CURRENT_VECTOR_SHARD,
            });
          }
        })
      );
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
            bg.writing(
              Effect.fnUntraced(function* (ctx) {
                yield* recordFailures(
                  ctx,
                  batch.map(({ item }) => item),
                  message
                );
              })
            )
          )
        );
      })
    );
  }
});

export const embedDueCards = (bg: BackgroundContext): Promise<void> =>
  runRejectingAsThrown(dueCardsEmbedding(bg));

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
          bg.writing(
            Effect.fnUntraced(function* (ctx) {
              for (const row of group) {
                yield* ctx.docs.delete(cardEmbeddings, row._id);
              }
            })
          )
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("[embedding] vector delete failed").pipe(
            Effect.annotateLogs({ message: causeMessage(cause) }),
            Effect.andThen(
              bg.writing(
                Effect.fnUntraced(function* (ctx) {
                  for (const row of group) {
                    const attempts = (row.attempts ?? 0) + 1;
                    yield* ctx.docs.patch(cardEmbeddings, row._id, {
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
        )
      );
    }
    yield* bg.writing(
      Effect.fnUntraced(function* (ctx) {
        for (const row of tombstones) {
          if (row.shard === undefined) {
            yield* ctx.docs.delete(cardEmbeddings, row._id);
          }
        }
      })
    );
  }
);

export const deleteTombstonedVectors = (bg: BackgroundContext): Promise<void> =>
  runRejectingAsThrown(tombstonedVectorsDeletion(bg));

const nextEmbeddingAt = Effect.fnUntraced(function* (
  ctx: AlarmReadContext
): Effect.fn.Return<number | null> {
  if (!isCoreConfigured(ctx.env)) {
    return null;
  }
  const [due] = yield* rows(
    ctx,
    ctx.docs.sql`due_at IS NOT NULL AND pending_vector_delete_at IS NULL`,
    1
  );
  const tombstone = (yield* rows(
    ctx,
    ctx.docs.sql`pending_vector_delete_at IS NOT NULL`,
    1
  ))[0];
  const times = [
    due ? Math.max(due.dueAt ?? 0, due.leaseUntil ?? 0) : null,
    tombstone
      ? (tombstone.leaseUntil ?? tombstone.pendingVectorDeleteAt ?? 0)
      : null,
  ].filter((at): at is number => at !== null);
  return times.length > 0 ? Math.min(...times) : null;
});

export const EMBEDDING_ALARM_JOB: AlarmJob = {
  name: "embeddings",
  nextAt: nextEmbeddingAt,
  run: (bg) =>
    isCoreConfigured(bg.env)
      ? Effect.andThen(dueCardsEmbedding(bg), tombstonedVectorsDeletion(bg))
      : Effect.void,
};
