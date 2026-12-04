import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  articleObjectDigest,
  replaceArticleImageTokens,
} from "@teak/convex/shared/article";
import { codePointLength } from "@teak/convex/shared/utils/codePoints";
import {
  FILES_EXTRACTED_TEXT_MAX_CHARACTERS,
  sha256Hex,
} from "@teak/files-protocol";
import { readBodyWithLimit } from "@teak/files-protocol/ssrf";
import { asc, eq } from "drizzle-orm";
import { cardTextContents } from "../../vault/schema";
import { tryResolveObjectUrl } from "../cards/fileUrls";
import { type CardDoc, readCardTranscript } from "../cards/finish";
import type { ReadContext, ReadEnv } from "../context";
import { documentsFrom } from "../documents";
import { V1Error } from "./envelope";

// `GET /v1/cards/{cardId}/content`: a card's stored text, as
// `card/documentText.ts` reads it on Convex. Without `kind` it is a link's
// article, then a document's text, then a transcript, then a note's own
// content; the full text of a document or article is read from storage.

export const CARD_TEXT_KINDS = [
  "document",
  "transcript",
  "content",
  "article",
] as const;

export type CardTextKind = (typeof CARD_TEXT_KINDS)[number];

const MAX_TEXT_ROWS_PER_CARD = 33;
const MAX_TEXT_BYTES = FILES_EXTRACTED_TEXT_MAX_CHARACTERS * 4;

interface TextSource {
  cardId: string;
  charCount: number;
  imageKeys?: string[];
  kind: CardTextKind;
  sourceKey?: string;
  text: string;
  truncated: boolean;
}

/** A card's text row of one kind (`getDocumentTextRow`, `getArticleTextRow`). */
const textRow = (
  ctx: Pick<ReadContext, "vault">,
  cardId: string,
  kind: "article" | "document"
) =>
  documentsFrom<Doc<"cardTextContents">>(
    cardTextContents,
    ctx.vault
      .select()
      .from(cardTextContents)
      .where(eq(cardTextContents.cardId, cardId))
      .orderBy(asc(cardTextContents.creationTime), asc(cardTextContents.id))
      .limit(MAX_TEXT_ROWS_PER_CARD)
      .values()
  ).find((row) => row.kind === kind) ?? null;

/** `getCardTextSource`: which stored text a card answers with. */
const cardTextSource = (
  ctx: Pick<ReadContext, "vault">,
  card: CardDoc,
  kind: CardTextKind | undefined
): TextSource | null => {
  const wants = (candidate: CardTextKind) =>
    kind === undefined || kind === candidate;
  if (wants("article") && card.article?.status === "ready") {
    const row = textRow(ctx, card._id, "article");
    if (row) {
      return {
        cardId: card._id,
        kind: "article",
        text: row.text,
        sourceKey: card.article.textKey,
        imageKeys: card.article.imageKeys,
        charCount: row.charCount,
        truncated: row.truncated,
      };
    }
  }
  if (wants("document") && card.hasExtractedText) {
    const row = textRow(ctx, card._id, "document");
    if (row) {
      return {
        cardId: card._id,
        kind: "document",
        text: row.text,
        sourceKey: row.sourceKey,
        charCount: row.charCount,
        truncated: row.truncated,
      };
    }
  }
  const transcript = wants("transcript")
    ? readCardTranscript(ctx, card)
    : undefined;
  if (transcript?.trim()) {
    return {
      cardId: card._id,
      kind: "transcript",
      text: transcript,
      charCount: card.aiTranscriptCharCount ?? codePointLength(transcript),
      truncated: false,
    };
  }
  if (
    wants("content") &&
    (card.type === "text" || card.type === "quote") &&
    card.content
  ) {
    return {
      cardId: card._id,
      kind: "content",
      text: card.content,
      charCount: codePointLength(card.content),
      truncated: false,
    };
  }
  return null;
};

const isLocalHost = (hostname: string) =>
  hostname === "localhost" || hostname === "127.0.0.1";

const digestOfStoredTextKey = (key: string): string | null =>
  /\/document-text\/([a-f0-9]{64})\.txt$/.exec(key)?.[1] ??
  articleObjectDigest(key);

/** `readDocumentText`: the stored text object, checked against its digest. */
export const readStoredText = async (
  env: ReadEnv,
  key: string
): Promise<string> => {
  const digest = digestOfStoredTextKey(key);
  if (!digest) {
    throw new Error("document_text_invalid_key");
  }
  const signed = await tryResolveObjectUrl(env, key);
  if (!signed) {
    throw new Error("invalid_storage_key_namespace");
  }
  const signedUrl = new URL(signed);
  const base = new URL(env.FILES_BASE ?? "");
  if (
    !(
      base.protocol === "https:" ||
      (base.protocol === "http:" && isLocalHost(base.hostname))
    ) ||
    base.username ||
    base.password ||
    signedUrl.origin !== base.origin ||
    signedUrl.pathname !== `/${key}`
  ) {
    throw new Error("document_text_invalid_read_origin");
  }
  // The files origin is the Core Worker's: reach it over its binding.
  const fetcher = env.CORE ?? globalThis;
  const response = await fetcher.fetch(signedUrl.toString(), {
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`document_text_read_failed:${response.status}`);
  }
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: false,
  }).decode(await readBodyWithLimit(response, MAX_TEXT_BYTES));
  if ((await sha256Hex(text)) !== digest) {
    throw new Error("document_text_hash_mismatch");
  }
  return text;
};

/** An article with its `teak-image:<n>` tokens as signed image links. */
const withSignedArticleImages = async (
  env: ReadEnv,
  markdown: string,
  imageKeys: readonly string[]
): Promise<string> => {
  const urls = await Promise.all(
    imageKeys.map((key) =>
      tryResolveObjectUrl(env, key).catch((error: unknown) => {
        // The article still reads without the image; its token stays a link.
        console.warn("[publicApi] article image unavailable", {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      })
    )
  );
  return replaceArticleImageTokens(
    markdown,
    (index) => urls[index] ?? undefined
  );
};

/** The content answer for a card, or the API's 404 for no stored text. */
export const cardContent = async (
  ctx: Pick<ReadContext, "env" | "vault">,
  card: CardDoc,
  kind: CardTextKind | undefined
) => {
  const source = cardTextSource(ctx, card, kind);
  if (!source) {
    throw new V1Error(
      404,
      "NO_CONTENT",
      kind
        ? `This card has no stored text of kind \`${kind}\``
        : "This card has no stored text"
    );
  }
  let { text, truncated } = source;
  if (source.sourceKey) {
    try {
      text = await readStoredText(ctx.env, source.sourceKey);
    } catch (error) {
      console.warn("[publicApi] stored document text unreadable", {
        cardId: card._id,
        message: error instanceof Error ? error.message : String(error),
      });
      truncated ||= Array.from(text).length < source.charCount;
    }
  }
  if (source.kind === "article") {
    text = await withSignedArticleImages(ctx.env, text, source.imageKeys ?? []);
  }
  return {
    cardId: source.cardId,
    kind: source.kind,
    text,
    charCount: source.charCount,
    truncated,
  };
};
