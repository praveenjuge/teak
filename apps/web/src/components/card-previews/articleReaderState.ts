import { opensOnRead } from "@teak/shared/text/article";
import { type ClientCard, processingStage } from "@/lib/cardTypes";

export type ArticleReaderState =
  | { kind: "ready" }
  /** The grid's copy of a card leaves its article out: the card's own read has it. */
  | { kind: "loading" }
  | { kind: "preparing" }
  | { kind: "failed" }
  | { kind: "none" };

export const articleReaderState = (
  card: Pick<
    ClientCard,
    "article" | "linkCategory" | "processingStatus" | "type"
  >
): ArticleReaderState => {
  if (card.type !== "link") {
    return { kind: "none" };
  }
  if (card.article) {
    return { kind: "ready" };
  }
  const stage = processingStage(card, "article")?.status;
  if (stage === "pending" || stage === "in_progress") {
    return { kind: "preparing" };
  }
  if (stage === "failed") {
    return { kind: "failed" };
  }
  // It opens on Read, so the picture first would only jump to the article.
  return card.article === undefined &&
    opensOnRead(card.linkCategory ?? undefined)
    ? { kind: "loading" }
    : { kind: "none" };
};
