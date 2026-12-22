import type { Doc } from "@teak/api/appApi/model";
import { stageFailed } from "@teak/shared/processingStatus";
import { Effect } from "effect";
import { runRejectingAsThrown } from "../../../backend/background/causeMessage";
import type { BackgroundContext } from "../../../backend/background/context";
import { patchCard } from "../../../backend/cards/cardWrites";
import { cardNeedsAiMetadata } from "../../../backend/cards/derived";
import { cards } from "../../../backend/vault/schema";
import {
  and,
  asc,
  desc,
  eq,
  isNull,
  lt,
  orderBy,
  sql,
  whereClause,
} from "../../../backend/vault/sqlExpr";
import { vaultQuery } from "../../../backend/vault/vaultSql";
import type { WriteContext } from "../../../backend/writes/context";
import { type ClusterEnv, startAiBackfill } from "../../../cluster";

// The AI backfill (`ai/backfill.ts`, `ai/queries.ts`): cards whose AI output
// never came are claimed a batch at a time, each attempt counted, and handed
// to a durable AI backfill run (src/cluster/aiBackfill.ts), which runs
// their AI steps against the vault.
// A card that failed every attempt in a day gives up with no tags.

type CardDoc = Doc<"cards">;

const AI_BACKFILL_INTERVAL_HOURS = 6;
const AI_BACKFILL_RETRY_WINDOW_HOURS = 24;
const MAX_AI_BACKFILL_ATTEMPTS =
  AI_BACKFILL_RETRY_WINDOW_HOURS / AI_BACKFILL_INTERVAL_HOURS;
const AI_BACKFILL_BATCH_SIZE = 50;
const AI_BACKFILL_GRACE_MS = 5 * 60 * 1000;
const AI_BACKFILL_SCAN_LIMIT = 5 * AI_BACKFILL_BATCH_SIZE;

const findCardsMissingAi = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<string[]> {
  if (ctx.account.deleting) {
    return [];
  }
  const createdBefore = ctx.now - AI_BACKFILL_GRACE_MS;
  const found: string[] = [];
  const seen = new Set<string>();
  for (const deleted of [isNull(cards.isDeleted), eq(cards.isDeleted, false)]) {
    for (const order of [asc, desc]) {
      if (found.length >= AI_BACKFILL_BATCH_SIZE) {
        break;
      }
      const ids = yield* vaultQuery<{ id: string }>(
        ctx.vault,
        sql`SELECT id FROM ${cards} ${whereClause(
          and(
            eq(cards.aiPending, true),
            deleted,
            lt(cards.createdAt, createdBefore)
          )
        )} ${orderBy(order(cards.createdAt), order(cards.creationTime))} LIMIT ${AI_BACKFILL_SCAN_LIMIT / 2}`
      );
      for (const { id } of ids) {
        if (seen.has(id)) {
          break;
        }
        seen.add(id);
        found.push(id);
        if (found.length >= AI_BACKFILL_BATCH_SIZE) {
          break;
        }
      }
    }
  }
  return found;
});

type AiBackfillClaim =
  | { outcome: "claimed"; attempt: number; rev: number }
  | { outcome: "exhausted" | "skipped" };

const claimAiBackfillCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<AiBackfillClaim> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (
    !card ||
    card.isDeleted === true ||
    !cardNeedsAiMetadata(card) ||
    ctx.account.deleting
  ) {
    return { outcome: "skipped" };
  }
  const attempts = card.aiBackfillAttempts ?? 0;
  if (attempts >= MAX_AI_BACKFILL_ATTEMPTS) {
    yield* patchCard(ctx, cardId, {
      aiTags: [],
      processingStatus: {
        ...(card.processingStatus ?? {}),
        metadata: stageFailed(
          ctx.now,
          "ai_backfill_exhausted",
          card.processingStatus?.metadata
        ),
      },
      updatedAt: ctx.now,
    });
    return { outcome: "exhausted" };
  }
  yield* ctx.docs.patch(cards, cardId, { aiBackfillAttempts: attempts + 1 });
  return {
    outcome: "claimed",
    attempt: attempts + 1,
    rev: card.processingRev ?? 0,
  };
});

export interface AiBackfillCards {
  cards: { attempt: number; cardId: string; rev: number }[];
  exhausted: number;
}

export const claimAiBackfillCards = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<AiBackfillCards> {
  const claimed: AiBackfillCards["cards"] = [];
  let exhausted = 0;
  for (const cardId of yield* findCardsMissingAi(ctx)) {
    const claim = yield* claimAiBackfillCard(ctx, cardId);
    if (claim.outcome === "claimed") {
      claimed.push({ attempt: claim.attempt, cardId, rev: claim.rev });
    } else if (claim.outcome === "exhausted") {
      exhausted += 1;
      console.warn("[ai/backfill] Gave up after repeated failures", {
        cardId,
      });
    }
  }
  return { cards: claimed, exhausted };
});

export const releaseAiBackfillCards = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardIds: readonly string[]
): Effect.fn.Return<null> {
  for (const cardId of cardIds) {
    const attempts =
      (yield* ctx.docs.get<CardDoc>(cards, cardId))?.aiBackfillAttempts ?? 0;
    if (attempts > 0 && !ctx.account.deleting) {
      yield* ctx.docs.patch(cards, cardId, {
        aiBackfillAttempts: attempts - 1,
      });
    }
  }
  return null;
});

export type AiBackfillHandOff = (
  env: BackgroundContext["env"],
  vault: string,
  cards: AiBackfillCards["cards"]
) => Promise<void>;

const startRuns: AiBackfillHandOff = (env, vault, claimed) =>
  startAiBackfill(env as unknown as ClusterEnv, vault, claimed);

export const runAiBackfill = (
  bg: BackgroundContext,
  handOff: AiBackfillHandOff = startRuns
): Promise<number> =>
  runRejectingAsThrown(
    Effect.gen(function* () {
      const { cards: claimed, exhausted } =
        yield* bg.writing(claimAiBackfillCards);
      if (exhausted > 0) {
        console.warn("[aiBackfill] gave up on cards after repeated failures", {
          exhausted,
        });
      }
      if (claimed.length === 0) {
        return 0;
      }
      yield* Effect.tryPromise(() =>
        handOff(bg.env, bg.teakUserId, claimed)
      ).pipe(
        Effect.onError(() =>
          bg
            .writing((ctx) =>
              releaseAiBackfillCards(
                ctx,
                claimed.map(({ cardId }) => cardId)
              )
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logError(
                  "[aiBackfill] could not release claimed cards",
                  cause
                )
              )
            )
        ),
        Effect.mapError((error) => error.cause)
      );
      return claimed.length;
    })
  );
