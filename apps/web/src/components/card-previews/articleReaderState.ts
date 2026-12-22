import { type ClientCard, processingStage } from "@/lib/cardTypes";

export type ArticleReaderState =
  | { kind: "ready" }
  | { kind: "preparing" }
  | { kind: "failed" }
  | { kind: "none" };

export const articleReaderState = (
  card: Pick<ClientCard, "article" | "processingStatus" | "type">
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
  return stage === "failed" ? { kind: "failed" } : { kind: "none" };
};
