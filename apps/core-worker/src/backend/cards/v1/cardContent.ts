import {
  articleObjectDigest,
  replaceArticleImageTokens,
} from "@teak/shared/article";
import { sha256Hex } from "@teak/shared/files/hash";
import { FILES_EXTRACTED_TEXT_MAX_CHARACTERS } from "@teak/shared/files/limits";
import { readBodyWithLimit } from "@teak/shared/files/ssrf";
import type { Doc } from "@teak/shared/model";
import { codePointLength } from "@teak/shared/utils/codePoints";
import { asc, eq } from "drizzle-orm";
import { Cause, Data, Effect } from "effect";
import { objectIsFrozen } from "../../../deletionGate";
import { causeMessage } from "../../background/causeMessage";
import { assertKeyInNamespace } from "../../background/core";
import type { ReadContext, ReadEnv } from "../../reads/context";
import { documentsFrom } from "../../reads/documents";
import { V1Error } from "../../reads/v1/envelope";
import { cardTextContents } from "../../vault/schema";
import { tryResolveObjectUrl } from "../fileUrls";
import { type CardDoc, readCardTranscript } from "../finish";

// `GET /v1/cards/{cardId}/content`: a card's stored text. Without `kind` it
// is a link's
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

const digestOfStoredTextKey = (key: string): string | null =>
  /\/document-text\/([a-f0-9]{64})\.txt$/.exec(key)?.[1] ??
  articleObjectDigest(key);

/** A stored text object that can't be read; `message` says why. */
export class StoredTextUnreadable extends Data.TaggedError(
  "StoredTextUnreadable"
)<{ message: string; cause?: unknown }> {}

const unreadable = (message: string, cause?: unknown) =>
  new StoredTextUnreadable({ message, ...(cause ? { cause } : {}) });

/** `readDocumentText`: the stored text object, checked against its digest. */
export const storedText = Effect.fn("storedText")(function* (
  env: ReadEnv,
  key: string
) {
  const digest = digestOfStoredTextKey(key);
  if (!digest) {
    return yield* Effect.fail(unreadable("document_text_invalid_key"));
  }
  yield* Effect.try({
    try: () => assertKeyInNamespace(env, key),
    catch: (cause) =>
      unreadable(cause instanceof Error ? cause.message : String(cause), cause),
  });
  const bucket = env.BUCKET;
  if (!bucket) {
    return yield* Effect.fail(unreadable("files_worker_not_configured"));
  }
  const attempt = <T>(run: () => PromiseLike<T>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        cause instanceof Error
          ? unreadable(cause.message, cause)
          : unreadable(String(cause), cause),
    });
  const gates = env.OBJECT_GATES;
  if (
    gates &&
    (yield* attempt(() =>
      objectIsFrozen({ BUCKET: bucket, OBJECT_GATES: gates }, key)
    ))
  ) {
    return yield* Effect.fail(unreadable("document_text_read_failed:404"));
  }
  const object = yield* attempt(() => bucket.get(key));
  if (!object) {
    return yield* Effect.fail(unreadable("document_text_read_failed:404"));
  }
  const bytes = yield* attempt(() =>
    readBodyWithLimit(new Response(object.body), MAX_TEXT_BYTES)
  );
  const text = yield* Effect.try({
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
    catch: (cause) =>
      unreadable(cause instanceof Error ? cause.message : String(cause), cause),
  });
  if ((yield* Effect.promise(() => sha256Hex(text))) !== digest) {
    return yield* Effect.fail(unreadable("document_text_hash_mismatch"));
  }
  return text;
});

/** `storedText` as a Promise. */
export const readStoredText = (env: ReadEnv, key: string): Promise<string> =>
  Effect.runPromise(storedText(env, key));

/** An article with its `teak-image:<n>` tokens as signed image links. */
const withSignedArticleImages = (
  env: ReadEnv,
  markdown: string,
  imageKeys: readonly string[]
) =>
  Effect.forEach(
    imageKeys,
    (key) =>
      Effect.tryPromise(() => tryResolveObjectUrl(env, key)).pipe(
        // The article still reads without the image; its token stays a link.
        Effect.catch((failed) =>
          Effect.as(
            Effect.logWarning("[publicApi] article image unavailable", {
              error: causeMessage(Cause.fail(failed.cause)),
            }),
            null
          )
        )
      ),
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map((urls) =>
      replaceArticleImageTokens(markdown, (index) => urls[index] ?? undefined)
    )
  );

/** The content answer for a card, or the API's 404 for no stored text. */
export const cardContent = Effect.fn("cardContent")(function* (
  ctx: Pick<ReadContext, "env" | "vault">,
  card: CardDoc,
  kind: CardTextKind | undefined
) {
  const source = cardTextSource(ctx, card, kind);
  if (!source) {
    return yield* Effect.fail(
      new V1Error(
        404,
        "NO_CONTENT",
        kind
          ? `This card has no stored text of kind \`${kind}\``
          : "This card has no stored text"
      )
    );
  }
  let { text, truncated } = source;
  if (source.sourceKey) {
    const stored = yield* storedText(ctx.env, source.sourceKey).pipe(
      Effect.catch((failed) =>
        Effect.as(
          Effect.logWarning("[publicApi] stored document text unreadable", {
            cardId: card._id,
            message: failed.message,
          }),
          null
        )
      )
    );
    if (stored === null) {
      truncated ||= Array.from(text).length < source.charCount;
    } else {
      text = stored;
    }
  }
  if (source.kind === "article") {
    text = yield* withSignedArticleImages(
      ctx.env,
      text,
      source.imageKeys ?? []
    );
  }
  return {
    cardId: source.cardId,
    kind: source.kind,
    text,
    charCount: source.charCount,
    truncated,
  };
});
