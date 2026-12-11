import { runWithAiUsage } from "../../ai/aiUsage";
import { linkOcrSourceKeys, normalizeImageOcrText } from "../../protocol";
import { type CardJob, guardOf, loadCard, runFilesOp } from "./context";

export type LinkTextOutcome =
  | { status: "read"; hasText: boolean }
  | { status: "skipped" };

export const readLinkImageText = async (
  job: CardJob
): Promise<LinkTextOutcome> => {
  const loaded = await loadCard(job);
  const card = loaded?.card;
  if (card?.type !== "link" || card.isDeleted) {
    return { status: "skipped" };
  }
  const keys = linkOcrSourceKeys(card.metadata?.linkPreview);
  if (keys.length === 0) {
    return { status: "skipped" };
  }
  return await runWithAiUsage(
    {
      cardId: job.cardId,
      userId: job.origin.vault,
    },
    async (): Promise<LinkTextOutcome> => {
      if ((await job.deps.aiGate(job.origin.vault)) !== "allowed") {
        return { status: "skipped" };
      }
      const texts: string[] = [];
      for (const sourceKey of keys) {
        const outcome = await runFilesOp(job, {
          op: "extract-image-text",
          params: { sourceKey },
        });
        if (outcome.kind === "ok" && outcome.data.text) {
          texts.push(outcome.data.text);
        }
      }
      const aiOcrText = normalizeImageOcrText(texts.join("\n\n")) ?? "";
      await job.deps.backend.cardProcessing(guardOf(job)).updateCardAI({
        aiOcrText,
        cardId: job.cardId,
        ocrCheckedAt: Date.now(),
      });
      return { hasText: aiOcrText !== "", status: "read" };
    }
  );
};
