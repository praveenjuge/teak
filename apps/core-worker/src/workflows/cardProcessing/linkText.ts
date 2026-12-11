import { Effect } from "effect";
import { withAiUsage } from "../../ai/aiUsage";
import { linkOcrSourceKeys, normalizeImageOcrText } from "../../protocol";
import { call } from "../step";
import { type CardJob, cardWrites, loadCard } from "./context";

export type LinkTextOutcome =
  | { status: "read"; hasText: boolean }
  | { status: "skipped" };

/** Reads the text in a link's preview images (OCR) and saves it on the card. */
export const readLinkImageText = Effect.fn("cardProcessing.readLinkImageText")(
  function* (job: CardJob) {
    const loaded = yield* loadCard(job);
    const card = loaded?.card;
    if (card?.type !== "link" || card.isDeleted) {
      return { status: "skipped" } satisfies LinkTextOutcome;
    }
    const keys = linkOcrSourceKeys(card.metadata?.linkPreview);
    if (keys.length === 0) {
      return { status: "skipped" } satisfies LinkTextOutcome;
    }
    return yield* Effect.gen(function* () {
      if (
        (yield* call(() => job.deps.aiGate(job.origin.vault))) !== "allowed"
      ) {
        return { status: "skipped" } satisfies LinkTextOutcome;
      }
      const texts: string[] = [];
      for (const sourceKey of keys) {
        const outcome = yield* job.deps.filesOp({
          op: "extract-image-text",
          params: { sourceKey },
        });
        if (outcome.kind === "ok" && outcome.data.text) {
          texts.push(outcome.data.text);
        }
      }
      const aiOcrText = normalizeImageOcrText(texts.join("\n\n")) ?? "";
      yield* cardWrites(job).updateCardAI({
        aiOcrText,
        cardId: job.cardId,
        ocrCheckedAt: Date.now(),
      });
      return {
        hasText: aiOcrText !== "",
        status: "read",
      } satisfies LinkTextOutcome;
    }).pipe(withAiUsage({ cardId: job.cardId, userId: job.origin.vault }));
  }
);
