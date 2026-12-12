import { anchorQuote } from "@teak/shared/highlights/anchor";
import { markdownToReaderText } from "@teak/shared/highlights/readerText";
import { Effect } from "effect";
import { registerDispatchKind } from "../../../backend/background/dispatch";
import { storedText } from "../../../backend/cards/v1/cardContent";
import {
  applyAnchors,
  type HighlightAnchor,
  pendingAnchors,
} from "../../../backend/highlights/highlights";
import type { WriteContext } from "../../../backend/writes/context";
import { insertDispatch } from "../../../backend/writes/outbox";

// Imported highlights arrive as quotes alone. Once a card's article is saved
// (`saveArticleText`), this finds each in the article's text as the reader
// shows it and records where it is (`highlight/anchorPending.ts`), as an outbox
// call the vault's alarm makes, retried with the outbox's backoff when the
// article can't be read.

const ANCHOR_KIND = "anchorPendingHighlights";

/** Queues the anchoring of a card's waiting highlights. */
export const queueHighlightAnchoring = (ctx: WriteContext, cardId: string) => {
  insertDispatch(ctx, {
    key: `highlights:${cardId}`,
    kind: ANCHOR_KIND,
    params: { cardId },
  });
};

registerDispatchKind(ANCHOR_KIND, {
  delivery: "call",
  run: (bg, row) =>
    Effect.gen(function* () {
      const { cardId } = row.params as { cardId: string };
      const source = yield* bg.writing((ctx) => pendingAnchors(ctx, cardId));
      if (!source) {
        return;
      }
      const text = markdownToReaderText(
        yield* storedText(bg.env, source.textKey),
        { imageCount: source.imageCount, title: source.title }
      );
      const anchors = source.pending.flatMap(
        ({ highlightId, quote }): HighlightAnchor[] => {
          const anchor = anchorQuote(text, { quote });
          return anchor
            ? [
                {
                  highlightId,
                  ...anchor,
                  // The text as found, so the quote matches its offsets.
                  quote: text.slice(anchor.start, anchor.end),
                },
              ]
            : [];
        }
      );
      if (anchors.length > 0) {
        yield* bg.writing((ctx) =>
          applyAnchors(ctx, { anchors, cardId, textKey: source.textKey })
        );
      }
    }),
});
