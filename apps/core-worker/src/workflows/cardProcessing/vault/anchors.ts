import { anchorQuote } from "@teak/shared/highlights/anchor";
import { markdownToReaderText } from "@teak/shared/highlights/readerText";
import { registerDispatchKind } from "../../../backend/background/dispatch";
import { readStoredText } from "../../../backend/cards/v1/cardContent";
import type { WriteContext } from "../../../backend/writes/context";
import {
  applyAnchors,
  type HighlightAnchor,
  pendingAnchors,
} from "../../../backend/writes/highlights/highlights";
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
  run: async (bg, row) => {
    const { cardId } = row.params as { cardId: string };
    const source = await bg.write((ctx) => pendingAnchors(ctx, cardId));
    if (!source) {
      return;
    }
    const text = markdownToReaderText(
      await readStoredText(bg.env, source.textKey),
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
      await bg.write((ctx) =>
        applyAnchors(ctx, { anchors, cardId, textKey: source.textKey })
      );
    }
  },
});
