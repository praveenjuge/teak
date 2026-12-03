import {
  MAX_CARD_LINKS,
  parseCardLinkIds,
} from "@teak/convex/shared/cardLinks";
import {
  cardDisplayTitle,
  cardPreviewText,
} from "@teak/convex/shared/cardTitle";
import {
  isCardHidden,
  isHiddenTagList,
  tagKey,
} from "@teak/convex/shared/tags";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { cardLinks } from "../../vault/schema";
import { type AppReads, appRead, convexId } from "../appApi";
import type { CardDoc } from "../cards/finish";
import type { ReadContext } from "../context";
import { loadCard, loadCards } from "./common";
import { searchDocuments } from "./fts";
import { cardListRange, takeRange } from "./lists";

// Links between text cards (`card/cardLinks.ts` on Convex): what a card's
// `[[…]]` links point at, the cards that link to one, and the cards to
// offer after `[[`.

const SUGGESTION_LIMIT = 8;
const SUGGESTION_SCAN_LIMIT = 40;
const BACKLINK_SCAN_LIMIT = 500;
const BACKLINK_PANEL_LIMIT = 50;
const TITLE_LOOKUP_LIMIT = 100;

interface LinkedCard {
  id: string;
  title: string;
  type: CardDoc["type"];
}

type TitleLookup = (rawId: string) => string | undefined;

/** Titles of linked cards, each read once, at most 100 per read. */
const titleLookup = (
  ctx: Pick<ReadContext, "vault">,
  userId: string
): TitleLookup => {
  const titles = new Map<string, string | undefined>();
  return (rawId) => {
    if (titles.has(rawId)) {
      return titles.get(rawId);
    }
    if (titles.size >= TITLE_LOOKUP_LIMIT) {
      return;
    }
    const card = loadCard(ctx, rawId);
    const title =
      card && card.userId === userId && !card.isDeleted
        ? cardDisplayTitle(card)
        : undefined;
    titles.set(rawId, title);
    return title;
  };
};

const linkedCard = (card: CardDoc, lookup: TitleLookup): LinkedCard => {
  const firstLine = (card.content ?? "").trimStart().split(/\r?\n/, 1)[0];
  const titles = new Map<string, string>();
  for (const id of parseCardLinkIds(firstLine)) {
    const title = lookup(id);
    if (title !== undefined) {
      titles.set(id, title);
    }
  }
  return {
    id: card._id,
    title: cardDisplayTitle(
      card,
      cardPreviewText(card, (title, id) => titles.get(id) ?? title)
    ),
    type: card.type,
  };
};

const normalizedTitle = (value: string) =>
  value.normalize("NFKC").trim().toLocaleLowerCase();

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

/** `rankCardLinkSuggestions`: exact titles, whole-word starts, then starts. */
const rankCardLinkSuggestions = <T extends { title: string }>(
  items: T[],
  query: string
): T[] => {
  const wanted = normalizedTitle(query);
  if (!wanted) {
    return items;
  }
  const rank = (title: string) => {
    const normalized = normalizedTitle(title);
    if (normalized === wanted) {
      return 0;
    }
    if (!normalized.startsWith(wanted)) {
      return 3;
    }
    return WORD_CHARACTER.test(normalized.charAt(wanted.length)) ? 2 : 1;
  };
  return items
    .map((item, index) => ({ index, item, rank: rank(item.title) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ item }) => item);
};

const suggestionCandidates = (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  text: string,
  includeHidden: boolean
): CardDoc[] => {
  if (!text) {
    // The newest library cards, hidden ones too: the caller drops them.
    return takeRange(
      ctx,
      cardListRange({ scope: "library", includeHidden: true }, "desc"),
      SUGGESTION_SCAN_LIMIT
    );
  }
  const documents = searchDocuments(
    ctx,
    "searchableText",
    text,
    { userId, archived: "any", includeHidden },
    SUGGESTION_SCAN_LIMIT
  );
  return loadCards(
    ctx,
    documents.map((document) => document.cardId)
  );
};

const HASH_TAG_PREFIX = "#";

const loadBacklinks = (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  cardId: string,
  limit: number,
  lookup: TitleLookup
) => {
  const rows = ctx.vault
    .select({ fromCardId: cardLinks.fromCardId, userId: cardLinks.userId })
    .from(cardLinks)
    .where(eq(cardLinks.toCardId, cardId))
    .orderBy(desc(cardLinks.creationTime), desc(cardLinks.id))
    .limit(BACKLINK_SCAN_LIMIT)
    .all();
  const visible = loadCards(
    ctx,
    rows.filter((row) => row.userId === userId).map((row) => row.fromCardId)
  )
    .filter(
      (card) => card.userId === userId && !card.isDeleted && !isCardHidden(card)
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    backlinks: visible.slice(0, limit).map((card) => linkedCard(card, lookup)),
    truncated: visible.length > limit || rows.length === BACKLINK_SCAN_LIMIT,
  };
};

export const CARD_LINK_READS: AppReads = {
  "cards:getCardLinkTargets": appRead(
    z.strictObject({ cardIds: z.array(z.string()) }),
    (ctx, { cardIds }) => {
      const userId = ctx.teakUserId;
      if (!userId) {
        return [];
      }
      const lookup = titleLookup(ctx, userId);
      return Array.from(new Set(cardIds))
        .slice(0, MAX_CARD_LINKS)
        .map((rawId) => {
          const card = loadCard(ctx, rawId);
          if (!card || card.userId !== userId || card.isDeleted) {
            return { id: rawId, missing: true, title: null, type: null };
          }
          return { ...linkedCard(card, lookup), missing: false };
        });
    }
  ),

  "cards:searchCardLinkSuggestions": appRead(
    z.strictObject({
      excludeCardId: z.string().optional(),
      query: z.string(),
    }),
    (ctx, args) => {
      const userId = ctx.teakUserId;
      if (!userId) {
        return [];
      }
      const words = args.query.trim().split(/\s+/).filter(Boolean);
      const tags = words
        .filter((word) => word.startsWith(HASH_TAG_PREFIX))
        .map((word) => tagKey(word.slice(1)));
      const includeHidden = isHiddenTagList(tags);
      const text = words
        .filter((word) => !word.startsWith(HASH_TAG_PREFIX))
        .join(" ")
        .slice(0, 200);
      const lookup = titleLookup(ctx, userId);
      const results = suggestionCandidates(ctx, userId, text, includeHidden)
        .filter(
          (card) =>
            card._id !== args.excludeCardId &&
            card.userId === userId &&
            !card.isDeleted &&
            (includeHidden || !isCardHidden(card))
        )
        .map((card) => linkedCard(card, lookup));
      return rankCardLinkSuggestions(results, text).slice(0, SUGGESTION_LIMIT);
    }
  ),

  "cards:getCardBacklinks": appRead(
    z.strictObject({ cardId: convexId() }),
    (ctx, args) => {
      const userId = ctx.teakUserId;
      const card = userId ? loadCard(ctx, args.cardId) : null;
      if (!(userId && card) || card.userId !== userId) {
        return { backlinks: [], hasMore: false };
      }
      const { backlinks, truncated } = loadBacklinks(
        ctx,
        userId,
        card._id,
        BACKLINK_PANEL_LIMIT,
        titleLookup(ctx, userId)
      );
      return { backlinks, hasMore: truncated };
    }
  ),
};
