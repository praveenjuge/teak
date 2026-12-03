import { cardTypes } from "@teak/convex/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/convex/shared/pins";
import { clampSearchLimit } from "@teak/convex/shared/search/constants";
import { isCardHidden } from "@teak/convex/shared/tags";
import { and, asc, eq, gte, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { cards, folderCards, folders } from "../../vault/schema";
import { type AppReads, appRead, convexId } from "../appApi";
import type { ReadContext } from "../context";
import { documentFrom, documentsFrom } from "../documents";
import { type CardDoc, finishCardDetail, finishCards } from "./finish";
import {
  type CardListScope,
  cardListOrder,
  cardListWhere,
  folderCardRowsOrder,
  folderCardRowsWhere,
  keepVisible,
  takeCardList,
} from "./list";

// The card reads the apps make outside search: the latest cards, one card,
// pinned cards, and whether an empty view hides cards. Each answers what
// its Convex function (`card/getCards.ts`, `card/getCard.ts`,
// `card/pins.ts`) answers.

/** One of the caller's cards, by ID, or null. */
export const readOwnCard = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  cardId: string
): CardDoc | null => {
  if (!ctx.teakUserId) {
    return null;
  }
  const card = documentFrom<CardDoc>(
    cards,
    ctx.vault.select().from(cards).where(eq(cards.id, cardId)).limit(1).values()
  );
  return card && card.userId === ctx.teakUserId ? card : null;
};

const cardDetail = async (ctx: ReadContext, cardId: string) => {
  const card = readOwnCard(ctx, cardId);
  return card ? await finishCardDetail(ctx, card) : null;
};

const viewScope = (
  view: "all" | "favorites" | "archive" | "trash" | undefined
): CardListScope => {
  if (view === "trash") {
    return "trash";
  }
  return view === "archive" ? "archive" : "library";
};

export const CARD_READS: AppReads = {
  "cards:getCards": appRead(
    z.strictObject({
      type: z.enum(cardTypes).optional(),
      favoritesOnly: z.boolean().optional(),
      limit: z.number().optional(),
    }),
    async (ctx, args) => {
      if (!ctx.teakUserId) {
        return [];
      }
      const list = keepVisible(
        takeCardList(
          ctx,
          {
            favoritesOnly: args.favoritesOnly,
            types: args.type ? [args.type] : undefined,
          },
          "desc",
          clampSearchLimit(args.limit)
        )
      );
      return await finishCards(ctx, list);
    }
  ),

  "cards:getCard": appRead(z.strictObject({ id: convexId() }), (ctx, args) =>
    cardDetail(ctx, args.id)
  ),

  "cards:getCardByUrlId": appRead(
    z.strictObject({ id: z.string() }),
    // A URL can hold anything; a string that names no card finds nothing.
    (ctx, args) => cardDetail(ctx, args.id.trim())
  ),

  "cards:getPinnedCards": appRead(z.strictObject({}), async (ctx) => {
    if (!ctx.teakUserId) {
      return [];
    }
    const pinned = documentsFrom<CardDoc>(
      cards,
      ctx.vault
        .select()
        .from(cards)
        .where(
          and(
            isNotNull(cards.pinPosition),
            gte(cards.pinPosition, Number.NEGATIVE_INFINITY)
          )
        )
        .orderBy(asc(cards.pinPosition), asc(cards.creationTime), asc(cards.id))
        .limit(MAX_PINNED_CARDS + 1)
        .values()
    );
    return await finishCards(ctx, keepVisible(pinned));
  }),

  "cards:viewHasHiddenCards": appRead(
    z.strictObject({
      view: z.enum(["all", "favorites", "archive", "trash"]).optional(),
      folderId: convexId().optional(),
    }),
    (ctx, args) => {
      if (!ctx.teakUserId) {
        return false;
      }
      // Asked only when the view shows no cards, so the newest card left in
      // the range, if any, is a hidden one.
      if (args.folderId) {
        const folder = documentFrom<{ userId: string }>(
          folders,
          ctx.vault
            .select()
            .from(folders)
            .where(eq(folders.id, args.folderId))
            .limit(1)
            .values()
        );
        if (!folder || folder.userId !== ctx.teakUserId) {
          return false;
        }
        const [row] = ctx.vault
          .select({ cardId: folderCards.cardId })
          .from(folderCards)
          .where(folderCardRowsWhere(args.folderId, {}))
          .orderBy(...folderCardRowsOrder("desc"))
          .limit(1)
          .all();
        const card = row ? readOwnCard(ctx, row.cardId) : null;
        return card !== null && isCardHidden(card);
      }
      const card = documentFrom<CardDoc>(
        cards,
        ctx.vault
          .select()
          .from(cards)
          .where(
            cardListWhere({
              includeHidden: true,
              favoritesOnly: args.view === "favorites",
              scope: viewScope(args.view),
            })
          )
          .orderBy(...cardListOrder("desc"))
          .limit(1)
          .values()
      );
      return card !== null && isCardHidden(card);
    }
  ),
};
