import { Effect } from "effect";
import { patchCard } from "../../../backend/cards/cardWrites";
import type { Doc } from "../../../backend/documents/model";
import { cards } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { queueObjectDeletion } from "../../../backend/writes/outbox";
import {
  documentTextObjectKey,
  searchPrefix,
} from "../../../storage/documentText";
import { ownerKeyPrefix } from "./linkMetadata";
import { textRowOf, writeTextRow } from "./textContents";

type CardDoc = Doc<"cards">;

const digestOfKey = (key: string): string | null =>
  /\/document-text\/([a-f0-9]{64})\.txt$/.exec(key)?.[1] ?? null;

export const saveDocumentText = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    cardId: string;
    charCount: number;
    key: string;
    text: string;
    truncated: boolean;
  }
): Effect.fn.Return<boolean> {
  const card = yield* ctx.docs.get<CardDoc>(cards, args.cardId);
  if (!card || ctx.account.deleting) {
    yield* queueObjectDeletion(ctx, args.key);
    return false;
  }
  if (
    args.key !==
    documentTextObjectKey(
      ownerKeyPrefix(ctx, ctx.teakUserId),
      card.id,
      digestOfKey(args.key) ?? ""
    )
  ) {
    return yield* Effect.die(new Error("document_text_invalid_key"));
  }
  yield* writeTextRow(ctx, yield* textRowOf(ctx, card.id, "document"), {
    cardId: card.id,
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
    yield* queueObjectDeletion(ctx, card.documentTextKey);
  }
  return yield* patchCard(ctx, card.id, {
    documentTextKey: args.key,
    hasExtractedText: true,
    extractedTextCharCount: args.charCount,
  });
});
