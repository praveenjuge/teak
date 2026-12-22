import type { Doc } from "@teak/api/appApi/model";
import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import { Effect } from "effect";
import { readOwnCard } from "../cards/reads";
import type { ReadContext } from "../reads/context";
import { highlights } from "../vault/schema";
import { vaultDocuments } from "../vault/vaultSql";

type HighlightDoc = Doc<"highlights">;

const isAnchored = (
  row: HighlightDoc
): row is HighlightDoc & { end: number; start: number } =>
  row.unanchored !== true && row.start !== undefined && row.end !== undefined;

const inArticleOrder = (rows: HighlightDoc[]): HighlightDoc[] =>
  [...rows].sort((a, b) => {
    const aStart = isAnchored(a) ? a.start : Number.POSITIVE_INFINITY;
    const bStart = isAnchored(b) ? b.start : Number.POSITIVE_INFINITY;
    return aStart === bStart ? a.createdAt - b.createdAt : aStart - bStart;
  });

export const listCardHighlights = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  cardId: string
): Effect.fn.Return<HighlightDoc[] | null> {
  const card = yield* readOwnCard(ctx, cardId);
  if (!card) {
    return null;
  }
  if (!card.hasHighlights) {
    return [];
  }
  return inArticleOrder(
    yield* vaultDocuments<HighlightDoc>(
      ctx.vault,
      highlights,
      ctx.vault
        .sql`WHERE card_id = ${cardId} ORDER BY created_at, creation_time, id LIMIT ${MAX_HIGHLIGHTS_PER_CARD * 2}`
    )
  );
});
