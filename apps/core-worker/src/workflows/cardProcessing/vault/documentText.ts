import { documentTextObjectKey, searchPrefix } from "@teak/shared/documentText";
import type { Doc } from "@teak/shared/model";
import { cards } from "../../../backend/vault/schema";
import { patchCard } from "../../../backend/writes/cards/cardWrites";
import type { WriteContext } from "../../../backend/writes/context";
import { queueObjectDeletion } from "../../../backend/writes/outbox";
import { ownerKeyPrefix } from "./linkMetadata";
import { textRowOf, writeTextRow } from "./textContents";

// A document's extracted text (`card/documentText.ts`): the Core Worker
// stores the whole text under a key named by its digest, and this records
// the search text row and points the card at it.

type CardDoc = Doc<"cards">;

const digestOfKey = (key: string): string | null =>
  /\/document-text\/([a-f0-9]{64})\.txt$/.exec(key)?.[1] ?? null;

/** `saveDocumentTextHandler` (onboarding calls it too: src/background/onboarding.ts). */
export const saveDocumentText = (
  ctx: WriteContext,
  args: {
    cardId: string;
    charCount: number;
    key: string;
    text: string;
    truncated: boolean;
  }
): boolean => {
  const card = ctx.docs.get<CardDoc>(cards, args.cardId);
  if (!card || ctx.account.deleting) {
    queueObjectDeletion(ctx, args.key);
    return false;
  }
  if (
    args.key !==
    documentTextObjectKey(
      ownerKeyPrefix(ctx, ctx.teakUserId),
      card._id,
      digestOfKey(args.key) ?? ""
    )
  ) {
    throw new Error("document_text_invalid_key");
  }
  writeTextRow(ctx, textRowOf(ctx, card._id, "document"), {
    cardId: card._id,
    kind: "document",
    text: searchPrefix(args.text),
    sourceKey: args.key,
    charCount: args.charCount,
    truncated: args.truncated,
  });
  if (
    card.documentTextKey === args.key &&
    card.hasExtractedText &&
    card.extractedTextCharCount === args.charCount
  ) {
    return true;
  }
  if (card.documentTextKey && card.documentTextKey !== args.key) {
    queueObjectDeletion(ctx, card.documentTextKey);
  }
  return patchCard(ctx, card._id, {
    documentTextKey: args.key,
    hasExtractedText: true,
    extractedTextCharCount: args.charCount,
  });
};
