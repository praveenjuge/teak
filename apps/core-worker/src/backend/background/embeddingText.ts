// The text a card is embedded from and its hash (search by meaning): pure,
// so every caller builds the same text.

import type { Doc } from "@teak/api/appApi/model";
import { ARTICLE_EMBEDDING_OPENING_CHARS } from "@teak/shared/article";
import { cardLinkTokensToText } from "@teak/shared/cardLinks";
import { CARD_EMBEDDING_VERSION } from "@teak/shared/files/embeddings";
import type { WithTranscript } from "@teak/shared/types";
import { runCrypto, sha256Hex } from "../../services/crypto";

const BODY_CHARS = 2000;
const MAX_TEXT_CHARS = 8000;

/** The card fields `buildEmbeddingText` reads. */
const EMBEDDING_TEXT_FIELDS = [
  "aiOcrText",
  "aiSummary",
  "aiTags",
  "content",
  "metadata",
  "metadataDescription",
  "metadataTitle",
  "notes",
  "tags",
  "url",
  "visualStyles",
] as const satisfies readonly (keyof Doc<"cards">)[];

/** Its transcript, when there is one, is read in from `cardTextContents`. */
export type EmbeddableCard = WithTranscript<
  Pick<Doc<"cards">, (typeof EMBEDDING_TEXT_FIELDS)[number]>
>;

/**
 * Every card field a card's embedding depends on: the text fields, the type
 * the hash includes, and the fields that say which extracted text (and
 * transcript) the embedding job reads with them.
 */
export const EMBEDDING_INPUT_FIELDS = [
  ...EMBEDDING_TEXT_FIELDS,
  "type",
  "article",
  "documentTextKey",
  "hasExtractedText",
  "aiTranscriptCharCount",
] as const satisfies readonly (keyof Doc<"cards">)[];

const embeddingInputOf = (
  card: Doc<"cards">,
  field: (typeof EMBEDDING_INPUT_FIELDS)[number]
) =>
  // Only a ready article's text is read, so its other states embed alike.
  field === "article"
    ? card.article?.status === "ready" && card.article.textKey
    : card[field];

/** Whether a write changed anything the card's embedding is built from. */
export const embeddingInputsChanged = (
  previous: Doc<"cards">,
  card: Doc<"cards">
): boolean =>
  EMBEDDING_INPUT_FIELDS.some(
    (field) =>
      JSON.stringify(embeddingInputOf(previous, field)) !==
      JSON.stringify(embeddingInputOf(card, field))
  );

const clean = (value: string | undefined) => value?.trim() || undefined;

/**
 * Most telling text first: the model reads only its first ~500 tokens. A
 * link's `extractedText` is its article (`extractedKind: "article"`): its
 * opening is the body, unless the link has content of its own that isn't
 * just its URL or title.
 */
export const buildEmbeddingText = (
  card: EmbeddableCard,
  extractedText?: string,
  extractedKind?: "article" | "document"
): string => {
  const preview = card.metadata?.linkPreview;
  const tags = [...(card.tags ?? []), ...(card.aiTags ?? [])]
    .map((tag) => tag.trim())
    .filter(Boolean);
  const content = clean(
    card.content ? cardLinkTokensToText(card.content) : undefined
  );
  const title = clean(card.metadataTitle) ?? clean(preview?.title);
  const isArticle = extractedKind === "article";
  const ownContent =
    content && content !== clean(card.url) && !(isArticle && content === title)
      ? content
      : undefined;
  const extracted = clean(extractedText);
  const body =
    ownContent ??
    (isArticle
      ? extracted?.slice(0, ARTICLE_EMBEDDING_OPENING_CHARS)
      : extracted) ??
    clean(card.aiTranscript);
  return [
    title,
    clean(card.metadataDescription) ?? clean(preview?.description),
    clean(card.aiSummary),
    tags.length ? `Tags: ${Array.from(new Set(tags)).join(", ")}` : undefined,
    clean(card.notes),
    card.visualStyles?.length
      ? `Style: ${card.visualStyles.join(", ")}`
      : undefined,
    clean(card.aiOcrText)?.slice(0, BODY_CHARS),
    body?.slice(0, BODY_CHARS),
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n")
    .slice(0, MAX_TEXT_CHARS);
};

export const embeddingHash = (text: string, type: string): Promise<string> =>
  runCrypto(sha256Hex(`${CARD_EMBEDDING_VERSION}\n${type}\n${text}`));
