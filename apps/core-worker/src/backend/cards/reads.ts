import { cardTypes } from "@teak/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/shared/pins";
import { clampSearchLimit } from "@teak/shared/search/constants";
import { isCardHidden } from "@teak/shared/tags";
import { Effect, Schema } from "effect";
import { type AppReads, appRead, DocumentId } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { documentFrom } from "../reads/documents";
import { cards, folderCards, folders } from "../vault/schema";
import { vaultDocument, vaultDocuments } from "../vault/vaultSql";
import { type CardDoc, finishedCardDetail, finishedCards } from "./finish";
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
// pinned cards, and whether an empty view hides cards.

/** One of the caller's cards, by ID, or null. */
export const readOwnCard = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  cardId: string
): CardDoc | null => {
  if (!ctx.teakUserId) {
    return null;
  }
  const card = vaultDocument<CardDoc>(
    ctx.vault,
    cards,
    ctx.vault.sql`WHERE id = ${cardId} LIMIT 1`
  );
  return card;
};

const cardDetail = (ctx: ReadContext, cardId: string) => {
  const card = readOwnCard(ctx, cardId);
  return card ? finishedCardDetail(ctx, card) : Effect.succeed(null);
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
    Schema.Struct({
      type: Schema.Literals(cardTypes).pipe(Schema.optional),
      favoritesOnly: Schema.optional(Schema.Boolean),
      limit: Schema.optional(Schema.Finite),
    }),
    (ctx, args) => {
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
      return finishedCards(ctx, list);
    }
  ),

  "cards:getCard": appRead(Schema.Struct({ id: DocumentId }), (ctx, args) =>
    cardDetail(ctx, args.id)
  ),

  "cards:getCardByUrlId": appRead(
    Schema.Struct({ id: Schema.String }),
    // A URL can hold anything; a string that names no card finds nothing.
    (ctx, args) => cardDetail(ctx, args.id.trim())
  ),

  "cards:getPinnedCards": appRead(Schema.Struct({}), (ctx) => {
    if (!ctx.teakUserId) {
      return [];
    }
    const pinned = vaultDocuments<CardDoc>(
      ctx.vault,
      cards,
      ctx.vault
        .sql`WHERE pin_position IS NOT NULL AND pin_position >= ${Number.NEGATIVE_INFINITY} ORDER BY pin_position, creation_time, id LIMIT ${MAX_PINNED_CARDS + 1}`
    );
    return finishedCards(ctx, keepVisible(pinned));
  }),

  "cards:viewHasHiddenCards": appRead(
    Schema.Struct({
      view: Schema.Literals(["all", "favorites", "archive", "trash"]).pipe(
        Schema.optional
      ),
      folderId: Schema.optional(DocumentId),
    }),
    (ctx, args) => {
      if (!ctx.teakUserId) {
        return false;
      }
      // Asked only when the view shows no cards, so the newest card left in
      // the range, if any, is a hidden one.
      if (args.folderId) {
        const folder = vaultDocument<{ userId: string }>(
          ctx.vault,
          folders,
          ctx.vault.sql`WHERE id = ${args.folderId} LIMIT 1`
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
