import { isCardHidden } from "@teak/shared/tags";
import { Effect, Schema } from "effect";
import { appRead, DocumentId } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { cards, folderCards, folders } from "../vault/schema";
import { orderBy, sql, whereClause } from "../vault/sqlExpr";
import { vaultDocument, vaultQuery } from "../vault/vaultSql";
import type { CardDoc } from "./finish";
import {
  type CardListScope,
  cardListOrder,
  cardListWhere,
  folderCardRowsOrder,
  folderCardRowsWhere,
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

const viewScope = (
  view: "all" | "favorites" | "archive" | "trash" | undefined
): CardListScope => {
  if (view === "trash") {
    return "trash";
  }
  return view === "archive" ? "archive" : "library";
};

export const viewHasHiddenCards = appRead(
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
);
