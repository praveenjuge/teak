import { Effect } from "effect";
import { ReadError } from "../reads/appApi";
import { type V1Reads, v1Json } from "../reads/v1/envelope";
import { listCardHighlights } from "./queries";

// `/v1` highlights, as the handlers in `publicApi/http/highlights.ts` answer
// them, with the public API's serializers (`publicApi/http/serializers.ts`).

export const serializeHighlight = (highlight: {
  _id: string;
  articleKey?: string;
  cardId: string;
  createdAt: number;
  end?: number;
  note?: string;
  prefix?: string;
  quote: string;
  source: string;
  start?: number;
  suffix?: string;
  unanchored?: boolean;
  updatedAt: number;
}) => ({
  anchored: highlight.unanchored !== true,
  articleKey: highlight.articleKey ?? null,
  cardId: highlight.cardId,
  createdAt: highlight.createdAt,
  end: highlight.end ?? null,
  id: highlight._id,
  note: highlight.note ?? null,
  prefix: highlight.prefix ?? null,
  quote: highlight.quote,
  source: highlight.source,
  start: highlight.start ?? null,
  suffix: highlight.suffix ?? null,
  updatedAt: highlight.updatedAt,
});

export const HIGHLIGHT_V1_READS: V1Reads = {
  listHighlights: Effect.fnUntraced(function* (ctx, call) {
    const rows = yield* listCardHighlights(ctx, call.params.cardId ?? "");
    if (!rows) {
      return yield* Effect.fail(
        new ReadError({ code: "NOT_FOUND", message: "Card not found" })
      );
    }
    return v1Json(200, { items: rows.map(serializeHighlight) });
  }),
};
