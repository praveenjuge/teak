import type { Doc } from "@teak/convex/_generated/dataModel";
import { stageFailed } from "@teak/convex/shared/processingStatus";
import { and, asc, desc, eq, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { patchCard } from "../../writes/cards/cardWrites";
import { cardNeedsAiMetadata } from "../../writes/cards/derived";
import type { WriteContext } from "../../writes/context";
import { type BackgroundContext, servesBackgroundWork } from "../context";
import { coreBackground } from "../core";
import { type GatewayFunctions, gateway } from "../gateway";

// The AI backfill (`ai/backfill.ts`, `ai/queries.ts`): cards whose AI output
// never came are claimed a batch at a time, each attempt counted, and handed
// to the Core Worker's queue, which runs their AI steps against the vault.
// A card that failed every attempt in a day gives up with no tags.

type CardDoc = Doc<"cards">;

const AI_BACKFILL_INTERVAL_HOURS = 6;
const AI_BACKFILL_RETRY_WINDOW_HOURS = 24;
const MAX_AI_BACKFILL_ATTEMPTS =
  AI_BACKFILL_RETRY_WINDOW_HOURS / AI_BACKFILL_INTERVAL_HOURS;
const AI_BACKFILL_BATCH_SIZE = 50;
const AI_BACKFILL_GRACE_MS = 5 * 60 * 1000;
const AI_BACKFILL_SCAN_LIMIT = 5 * AI_BACKFILL_BATCH_SIZE;

/**
 * `findCardsMissingAiCandidates`: cards still waiting for AI output five
 * minutes after they were saved, half of each pass from the oldest and half
 * from the newest, outside Trash.
 */
const findCardsMissingAi = (ctx: WriteContext): string[] => {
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
      const ids = ctx.vault
        .select({ id: cards.id })
        .from(cards)
        .where(
          and(
            eq(cards.aiPending, true),
            deleted,
            lt(cards.createdAt, createdBefore)
          )
        )
        .orderBy(order(cards.createdAt), order(cards.creationTime))
        .limit(AI_BACKFILL_SCAN_LIMIT / 2)
        .all();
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
};

type AiBackfillClaim =
  | { outcome: "claimed"; rev: number }
  | { outcome: "exhausted" | "skipped" };

/** `claimAiBackfillCard`: counts one more attempt, or gives up. */
const claimAiBackfillCard = (
  ctx: WriteContext,
  cardId: string
): AiBackfillClaim => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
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
    patchCard(ctx, cardId, {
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
  ctx.docs.patch(cards, cardId, { aiBackfillAttempts: attempts + 1 });
  return { outcome: "claimed", rev: card.processingRev ?? 0 };
};

export interface AiBackfillCards {
  cards: { cardId: string; rev: number }[];
  exhausted: number;
}

/** `claimAiBackfillCards`. */
export const claimAiBackfillCards = (ctx: WriteContext): AiBackfillCards => {
  const claimed: AiBackfillCards["cards"] = [];
  let exhausted = 0;
  for (const cardId of findCardsMissingAi(ctx)) {
    const claim = claimAiBackfillCard(ctx, cardId);
    if (claim.outcome === "claimed") {
      claimed.push({ cardId, rev: claim.rev });
    } else if (claim.outcome === "exhausted") {
      exhausted += 1;
      console.warn("[ai/backfill] Gave up after repeated failures", {
        cardId,
      });
    }
  }
  return { cards: claimed, exhausted };
};

/** `releaseAiBackfillCards`: hands back attempts a failed hand-off took. */
export const releaseAiBackfillCards = (
  ctx: WriteContext,
  cardIds: readonly string[]
): null => {
  for (const cardId of cardIds) {
    const attempts =
      ctx.docs.get<CardDoc>(cards, cardId)?.aiBackfillAttempts ?? 0;
    if (attempts > 0 && !ctx.account.deleting) {
      ctx.docs.patch(cards, cardId, { aiBackfillAttempts: attempts - 1 });
    }
  }
  return null;
};

/**
 * The vault's AI backfill pass (`enqueueAiBackfill`): claims a batch and
 * queues it on the Core Worker, releasing the claims when that fails.
 * Answers how many cards it queued.
 */
export const runAiBackfill = async (bg: BackgroundContext): Promise<number> => {
  if (!servesBackgroundWork(bg.env, bg.stores.vault)) {
    return 0;
  }
  const { cards: claimed, exhausted } = await bg.write(claimAiBackfillCards);
  if (exhausted > 0) {
    console.warn("[aiBackfill] gave up on cards after repeated failures", {
      exhausted,
    });
  }
  if (claimed.length === 0) {
    return 0;
  }
  try {
    await coreBackground(bg.env).aiBackfill(bg.teakUserId, claimed);
  } catch (error) {
    await bg
      .write((ctx) =>
        releaseAiBackfillCards(
          ctx,
          claimed.map(({ cardId }) => cardId)
        )
      )
      .catch((releaseError: unknown) => {
        console.error("[aiBackfill] could not release claimed cards", {
          error:
            releaseError instanceof Error
              ? releaseError.message
              : String(releaseError),
        });
      });
    throw error;
  }
  return claimed.length;
};

export const BACKFILL_GATEWAY: GatewayFunctions = {
  "ai/backfill:claimAiBackfillCards": gateway.mutation(
    z.strictObject({}),
    claimAiBackfillCards
  ),
  "ai/backfill:releaseAiBackfillCards": gateway.mutation(
    z.strictObject({ cardIds: z.array(convexId()) }),
    (ctx, { cardIds }) => releaseAiBackfillCards(ctx, cardIds)
  ),
};
