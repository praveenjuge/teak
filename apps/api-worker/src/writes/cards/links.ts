import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  MAX_CARD_LINKS,
  mayHaveCardLinks,
  parseCardLinkIds,
} from "@teak/convex/shared/cardLinks";
import { asc, eq } from "drizzle-orm";
import { convexId } from "../../reads/appApi";
import { cardLinks, cards } from "../../vault/schema";
import type { WriteContext } from "../context";

// A text card's `[[Title|teak:<id>]]` links as rows (`card/cardLinks.ts`):
// one per card it links to, so the target can list its backlinks. Convex
// rebuilds them in a scheduled mutation; here they are a follow-up of the
// write that changed the card, and land in the same transaction.

type CardDoc = Doc<"cards">;
type LinkDoc = Doc<"cardLinks">;

const DELETE_PAGE_SIZE = 500;
const isCardId = (value: string) => convexId().safeParse(value).success;

const outgoing = (ctx: WriteContext, cardId: string, limit: number) =>
  ctx.docs.decode<LinkDoc>(
    cardLinks,
    ctx.docs
      .select(cardLinks)
      .where(eq(cardLinks.fromCardId, cardId))
      .orderBy(asc(cardLinks.toCardId), asc(cardLinks.creationTime))
      .limit(limit)
      .values()
  );

const incoming = (ctx: WriteContext, cardId: string, limit: number) =>
  ctx.docs.decode<LinkDoc>(
    cardLinks,
    ctx.docs
      .select(cardLinks)
      .where(eq(cardLinks.toCardId, cardId))
      .orderBy(asc(cardLinks.creationTime))
      .limit(limit)
      .values()
  );

export const cardLinksMayChange = (
  previous: CardDoc | undefined,
  card: CardDoc
): boolean => {
  if (!previous) {
    return mayHaveCardLinks(card.content);
  }
  if (previous.content === card.content && previous.type === card.type) {
    return false;
  }
  return mayHaveCardLinks(previous.content) || mayHaveCardLinks(card.content);
};

/**
 * `syncCardLinks`: rebuilds the card's outgoing rows from its content as it
 * is when the follow-up runs, so the last write wins. Only the owner's other
 * cards get rows.
 */
const syncCardLinks = (ctx: WriteContext, cardId: string) => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  const existing = outgoing(ctx, cardId, MAX_CARD_LINKS * 2);
  if (card && ctx.account.deleting) {
    return;
  }
  const wanted = new Set<string>();
  if (card && card.type === "text") {
    for (const rawId of parseCardLinkIds(card.content)) {
      if (!isCardId(rawId) || rawId === cardId || wanted.has(rawId)) {
        continue;
      }
      const target = ctx.docs.get<CardDoc>(cards, rawId);
      if (target?.userId === card.userId) {
        wanted.add(rawId);
      }
    }
  }
  const kept = new Set<string>();
  for (const row of existing) {
    if (wanted.has(row.toCardId) && !kept.has(row.toCardId)) {
      kept.add(row.toCardId);
    } else {
      ctx.docs.delete(cardLinks, row._id);
    }
  }
  if (!card) {
    return;
  }
  for (const toCardId of wanted) {
    if (!kept.has(toCardId)) {
      ctx.docs.insert(cardLinks, {
        createdAt: ctx.now,
        fromCardId: cardId,
        toCardId,
        userId: card.userId,
      });
    }
  }
};

/** `scheduleCardLinkSync`. */
export const scheduleCardLinkSync = (ctx: WriteContext, cardId: string) => {
  ctx.schedule(() => syncCardLinks(ctx, cardId));
};

/** `deleteCardLinksForCard`: a deleted card's rows, both ways. */
const deleteCardLinksForCard = (ctx: WriteContext, cardId: string) => {
  const out = outgoing(ctx, cardId, DELETE_PAGE_SIZE);
  const into = incoming(ctx, cardId, DELETE_PAGE_SIZE - out.length);
  for (const row of [...out, ...into]) {
    ctx.docs.delete(cardLinks, row._id);
  }
  if (out.length + into.length >= DELETE_PAGE_SIZE) {
    ctx.schedule(() => deleteCardLinksForCard(ctx, cardId));
  }
};

/** `scheduleDeletedCardLinkCleanup`. */
export const scheduleDeletedCardLinkCleanup = (
  ctx: WriteContext,
  cardId: string
) => {
  if (
    outgoing(ctx, cardId, 1).length > 0 ||
    incoming(ctx, cardId, 1).length > 0
  ) {
    ctx.schedule(() => deleteCardLinksForCard(ctx, cardId));
  }
};
