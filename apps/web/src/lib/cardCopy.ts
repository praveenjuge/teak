import { cardLinkTokensToText } from "@teak/shared/cards/cardLinks";
import { Effect } from "effect";
import { hasEditableText } from "./cardTypes";

export type CardCopyKind = "image" | "link" | "text";

export interface CopyableCard {
  content?: string;
  isDeleted?: boolean;
  mimeType?: string | null;
  type?: string;
  url?: string | null;
}

// The clipboard holds PNGs, which an SVG isn't.
const copiesImageFile = (card: CopyableCard) =>
  card.type === "image" && card.mimeType !== "image/svg+xml";

export function cardCopyKind(card: CopyableCard): CardCopyKind | null {
  if (card.isDeleted) {
    return null;
  }
  if (copiesImageFile(card)) {
    return "image";
  }
  if (card.url) {
    return "link";
  }
  if (hasEditableText(card.type)) {
    return "text";
  }
  return null;
}

export function cardCopyText(
  card: CopyableCard,
  content: string | undefined = card.content
): string {
  const kind = cardCopyKind(card);
  if (kind === "link") {
    return card.url ?? "";
  }
  return kind === "text" ? cardLinkTokensToText(content ?? "") : "";
}

/**
 * The image's original file to copy: a fresh address for it, so a grid's
 * smaller preview is never what's copied, or `fallbackUrl` for a card not
 * saved yet.
 */
export const resolveImageCopyUrl = <E>({
  cardId,
  fallbackUrl,
  fileUrl,
  saved,
}: {
  cardId: string;
  fallbackUrl: string;
  fileUrl: (cardId: string) => Effect.Effect<string | null, E>;
  saved: boolean;
}): Effect.Effect<string, E> =>
  saved
    ? Effect.map(fileUrl(cardId), (url) => url ?? fallbackUrl)
    : Effect.succeed(fallbackUrl);
