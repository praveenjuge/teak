import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  FREE_TIER_LIMIT,
} from "@teak/shared/constants";
import { Effect } from "effect";
import { vaultRow } from "../vault/vaultSql";
import { refuse, type WriteContext } from "../writes/context";

// The free plan's card count: the cards out of Trash, counted
// (`cards_deleted_saved`). A vault runs one write at a time, so the count
// can't race another write.

const countActiveCards = Effect.fnUntraced(function* (
  ctx: WriteContext,
  exceptId?: string
): Effect.fn.Return<number> {
  return (
    (yield* vaultRow<{ n: number }>(
      ctx.vault.sql<{
        n: number;
      }>`SELECT count(*) AS "n" FROM cards WHERE is_deleted IS NULL ${exceptId === undefined ? ctx.vault.sql`` : ctx.vault.sql`AND id <> ${exceptId}`}`
    ))?.n ?? 0
  );
});

export const assertCardCapacity = Effect.fnUntraced(function* (
  ctx: WriteContext,
  hasPremium: boolean | undefined,
  cardId?: string
) {
  if (hasPremium) {
    return;
  }
  if ((yield* countActiveCards(ctx, cardId)) >= FREE_TIER_LIMIT) {
    return yield* Effect.fail(
      refuse(
        CARD_ERROR_CODES.CARD_LIMIT_REACHED,
        CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED
      )
    );
  }
});
