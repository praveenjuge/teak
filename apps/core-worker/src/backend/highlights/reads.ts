import { z } from "zod";
import { type AppReads, appRead, documentId } from "../reads/appApi";
import { listCardHighlights } from "./queries";

// The app API's highlight reads: a card's highlights, or `[]` when no one is
// signed in.

export const HIGHLIGHT_READS: AppReads = {
  "highlight/highlights:listForCard": appRead(
    z.strictObject({ cardId: documentId() }),
    (ctx, { cardId }) =>
      ctx.teakUserId ? (listCardHighlights(ctx, cardId) ?? []) : []
  ),
};
