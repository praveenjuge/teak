import { cardTypes } from "@teak/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/shared/pins";
import { clampSearchLimit } from "@teak/shared/search/constants";
import { isCardHidden } from "@teak/shared/tags";
import { Effect, Schema } from "effect";
import { type AppReads, appRead, DocumentId } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { cards, folderCards, folders } from "../vault/schema";
import { orderBy, sql, whereClause } from "../vault/sqlExpr";
import { vaultDocument, vaultDocuments, vaultQuery } from "../vault/vaultSql";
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

export const readOwnCard = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  cardId: string
): Effect.fn.Return<CardDoc | null> {
  if (!ctx.teakUserId) {
    return null;
  }
  const card = yield* vaultDocument<CardDoc>(
    ctx.vault,
    cards,
    ctx.vault.sql`WHERE id = ${cardId} LIMIT 1`
  );
  return card;
});

const cardDetail = Effect.fnUntraced(function* (
  ctx: ReadContext,
  cardId: string
) {
  const card = yield* readOwnCard(ctx, cardId);
  return card ? yield* finishedCardDetail(ctx, card) : null;
});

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
    Effect.fnUntraced(function* (ctx, args) {
      if (!ctx.teakUserId) {
        return [];
      }
      const list = keepVisible(
        yield* takeCardList(
          ctx,
          {
            favoritesOnly: args.favoritesOnly,
            types: args.type ? [args.type] : undefined,
          },
          "desc",
          clampSearchLimit(args.limit)
        )
      );
      return yield* finishedCards(ctx, list);
    })
  ),

  "cards:getCard": appRead(Schema.Struct({ id: DocumentId }), (ctx, args) =>
    cardDetail(ctx, args.id)
  ),

  "cards:getCardByUrlId": appRead(
    Schema.Struct({ id: Schema.String }),
    (ctx, args) => cardDetail(ctx, args.id.trim())
  ),

  "cards:getPinnedCards": appRead(
    Schema.Struct({}),
    Effect.fnUntraced(function* (ctx) {
      if (!ctx.teakUserId) {
        return [];
      }
      const pinned = yield* vaultDocuments<CardDoc>(
        ctx.vault,
        cards,
        ctx.vault
          .sql`WHERE pin_position IS NOT NULL AND pin_position >= ${Number.NEGATIVE_INFINITY} ORDER BY pin_position, creation_time, id LIMIT ${MAX_PINNED_CARDS + 1}`
      );
      return yield* finishedCards(ctx, keepVisible(pinned));
    })
  ),

  "cards:viewHasHiddenCards": appRead(
    Schema.Struct({
      view: Schema.Literals(["all", "favorites", "archive", "trash"]).pipe(
        Schema.optional
      ),
      folderId: Schema.optional(DocumentId),
    }),
    Effect.fnUntraced(function* (ctx, args) {
      if (!ctx.teakUserId) {
        return false;
      }
      if (args.folderId) {
        const folder = yield* vaultDocument<{ userId: string }>(
          ctx.vault,
          folders,
          ctx.vault.sql`WHERE id = ${args.folderId} LIMIT 1`
        );
        if (!folder || folder.userId !== ctx.teakUserId) {
          return false;
        }
        const [row] = yield* vaultQuery<{ cardId: string }>(
          ctx.vault,
          sql`SELECT card_id AS "cardId" FROM ${folderCards} ${whereClause(folderCardRowsWhere(args.folderId, {}))} ${orderBy(...folderCardRowsOrder("desc"))} LIMIT ${1}`
        );
        const card = row ? yield* readOwnCard(ctx, row.cardId) : null;
        return card !== null && isCardHidden(card);
      }
      const card = yield* vaultDocument<CardDoc>(
        ctx.vault,
        cards,
        sql`${whereClause(
          cardListWhere({
            includeHidden: true,
            favoritesOnly: args.view === "favorites",
            scope: viewScope(args.view),
          })
        )} ${orderBy(...cardListOrder("desc"))} LIMIT ${1}`
      );
      return card !== null && isCardHidden(card);
    })
  ),
};
