import { MAX_CARD_LINKS, parseCardLinkIds } from "@teak/shared/cardLinks";
import { cardDisplayTitle, cardPreviewText } from "@teak/shared/cardTitle";
import { isCardHidden, isHiddenTagList, tagKey } from "@teak/shared/tags";
import { Effect, Schema } from "effect";
import type { CardDoc } from "../cards/finish";
import type { InvalidCursorError } from "../reads/appApi";
import { type AppReads, appRead, DocumentId } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { vaultRows } from "../vault/vaultSql";
import { loadCard, loadCards } from "./common";
import { searchDocuments } from "./fts";
import { cardListRange, takeRange } from "./lists";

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

type TitleLookup = (rawId: string) => Effect.Effect<string | undefined>;

/** Titles of linked cards, each read once, at most 100 per read. */
const titleLookup = (ctx: Pick<ReadContext, "vault">): TitleLookup => {
  const titles = new Map<string, string | undefined>();
  return Effect.fnUntraced(function* (rawId) {
    if (titles.has(rawId)) {
      return titles.get(rawId);
    }
    if (titles.size >= TITLE_LOOKUP_LIMIT) {
      return;
    }
    const card = yield* loadCard(ctx, rawId);
    const title = card && !card.isDeleted ? cardDisplayTitle(card) : undefined;
    titles.set(rawId, title);
    return title;
  });
};

const linkedCard = Effect.fnUntraced(function* (
  card: CardDoc,
  lookup: TitleLookup
): Effect.fn.Return<LinkedCard> {
  const firstLine = (card.content ?? "").trimStart().split(/\r?\n/, 1)[0];
  const titles = new Map<string, string>();
  for (const id of parseCardLinkIds(firstLine)) {
    const title = yield* lookup(id);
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
});

const normalizedTitle = (value: string) =>
  value.normalize("NFKC").trim().toLocaleLowerCase();

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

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

const suggestionCandidates = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  text: string,
  includeHidden: boolean
): Effect.fn.Return<CardDoc[], InvalidCursorError> {
  if (!text) {
    return yield* takeRange(
      ctx,
      cardListRange({ scope: "library", includeHidden: true }, "desc"),
      SUGGESTION_SCAN_LIMIT
    );
  }
  const documents = yield* searchDocuments(
    ctx,
    "searchableText",
    text,
    { userId, archived: "any", includeHidden },
    SUGGESTION_SCAN_LIMIT
  );
  return yield* loadCards(
    ctx,
    documents.map((document) => document.cardId)
  );
});

const HASH_TAG_PREFIX = "#";

const loadBacklinks = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  cardId: string,
  limit: number,
  lookup: TitleLookup
) {
  const rows = yield* vaultRows<{ fromCardId: string }>(
    ctx.vault.sql<{
      fromCardId: string;
    }>`SELECT from_card_id AS "fromCardId" FROM card_links WHERE to_card_id = ${cardId} ORDER BY creation_time DESC, id DESC LIMIT ${BACKLINK_SCAN_LIMIT}`
  );
  const visible = (yield* loadCards(
    ctx,
    rows.map((row) => row.fromCardId)
  ))
    .filter((card) => !(card.isDeleted || isCardHidden(card)))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    backlinks: yield* Effect.forEach(visible.slice(0, limit), (card) =>
      linkedCard(card, lookup)
    ),
    truncated: visible.length > limit || rows.length === BACKLINK_SCAN_LIMIT,
  };
});

export const CARD_LINK_READS: AppReads = {
  "cards:getCardLinkTargets": appRead(
    Schema.Struct({ cardIds: Schema.mutable(Schema.Array(Schema.String)) }),
    Effect.fnUntraced(function* (ctx, { cardIds }) {
      const userId = ctx.teakUserId;
      if (!userId) {
        return [];
      }
      const lookup = titleLookup(ctx);
      return yield* Effect.forEach(
        Array.from(new Set(cardIds)).slice(0, MAX_CARD_LINKS),
        Effect.fnUntraced(function* (rawId) {
          const card = yield* loadCard(ctx, rawId);
          if (!card || card.isDeleted) {
            return { id: rawId, missing: true, title: null, type: null };
          }
          return { ...(yield* linkedCard(card, lookup)), missing: false };
        })
      );
    })
  ),

  "cards:searchCardLinkSuggestions": appRead(
    Schema.Struct({
      excludeCardId: Schema.optional(Schema.String),
      query: Schema.String,
    }),
    Effect.fnUntraced(function* (ctx, args) {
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
      const lookup = titleLookup(ctx);
      const candidates = (yield* suggestionCandidates(
        ctx,
        userId,
        text,
        includeHidden
      )).filter(
        (card) =>
          card._id !== args.excludeCardId &&
          !card.isDeleted &&
          (includeHidden || !isCardHidden(card))
      );
      const results = yield* Effect.forEach(candidates, (card) =>
        linkedCard(card, lookup)
      );
      return rankCardLinkSuggestions(results, text).slice(0, SUGGESTION_LIMIT);
    })
  ),

  "cards:getCardBacklinks": appRead(
    Schema.Struct({ cardId: DocumentId }),
    Effect.fnUntraced(function* (ctx, args) {
      const userId = ctx.teakUserId;
      const card = userId ? yield* loadCard(ctx, args.cardId) : null;
      if (!(userId && card)) {
        return { backlinks: [], hasMore: false };
      }
      const { backlinks, truncated } = yield* loadBacklinks(
        ctx,
        card._id,
        BACKLINK_PANEL_LIMIT,
        titleLookup(ctx)
      );
      return { backlinks, hasMore: truncated };
    })
  ),
};
