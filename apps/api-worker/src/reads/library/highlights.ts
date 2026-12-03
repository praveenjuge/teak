import type { Doc } from "@teak/convex/_generated/dataModel";
import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/convex/shared/highlights/constants";
import { asc, eq } from "drizzle-orm";
import { highlights } from "../../vault/schema";
import { readOwnCard } from "../cards/reads";
import type { ReadContext } from "../context";
import { documentsFrom } from "../documents";

// A card's highlights, as `highlight/highlights.ts` lists them: in the
// order they sit in the article, unanchored ones last.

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

/**
 * `listHighlightsForUser`: the card's highlights, or null when the card
 * isn't the caller's.
 */
export const listCardHighlights = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  cardId: string
): HighlightDoc[] | null => {
  const card = readOwnCard(ctx, cardId);
  if (!card) {
    return null;
  }
  if (!card.hasHighlights) {
    return [];
  }
  return inArticleOrder(
    documentsFrom<HighlightDoc>(
      highlights,
      ctx.vault
        .select()
        .from(highlights)
        .where(eq(highlights.cardId, cardId))
        .orderBy(
          asc(highlights.createdAt),
          asc(highlights.creationTime),
          asc(highlights.id)
        )
        .limit(MAX_HIGHLIGHTS_PER_CARD * 2)
        .values()
    )
  );
};
