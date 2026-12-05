import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  documentTextObjectKey,
  searchPrefix,
} from "@teak/convex/shared/documentText";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { patchCard } from "../../writes/cards/cardWrites";
import type { WriteContext } from "../../writes/context";
import { queueObjectDeletion } from "../../writes/outbox";
import { type GatewayFunctions, gateway } from "../gateway";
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
      ownerKeyPrefix(ctx, card.userId),
      card._id,
      digestOfKey(args.key) ?? ""
    )
  ) {
    throw new Error("document_text_invalid_key");
  }
  writeTextRow(ctx, textRowOf(ctx, card._id, "document"), {
    cardId: card._id,
    userId: card.userId,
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

export const DOCUMENT_TEXT_GATEWAY: GatewayFunctions = {
  "card/documentText:saveDocumentText": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      key: z.string(),
      text: z.string(),
      charCount: z.number(),
      truncated: z.boolean(),
    }),
    saveDocumentText,
    { guarded: true }
  ),
};
