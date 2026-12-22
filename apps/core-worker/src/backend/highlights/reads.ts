import { Effect, Schema } from "effect";
import { type AppReads, appRead, DocumentId } from "../reads/appApi";
import { listCardHighlights } from "./queries";

// The app API's highlight reads: a card's highlights, or `[]` when no one is
// signed in.

export const HIGHLIGHT_READS: AppReads = {
  "highlight/highlights:listForCard": appRead(
    Schema.Struct({ cardId: DocumentId }),
    Effect.fnUntraced(function* (ctx, { cardId }) {
      return ctx.teakUserId
        ? ((yield* listCardHighlights(ctx, cardId)) ?? [])
        : [];
    })
  ),
};
