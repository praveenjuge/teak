import type { TeakTranslator } from "@teak/i18n";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import { US_ENGLISH_LOCALE } from "../../lib/englishTranslators";
import {
  type ExifTranslator,
  formatExifFields,
  type ImageExif,
} from "../../lib/exif";
import { formatPublishedDate } from "../../lib/linkByline";

export type CardDetailsTranslator = TeakTranslator<"cardModal.details">;

export function formatCardDate(
  timestamp: number,
  locale: string | undefined = US_ENGLISH_LOCALE
) {
  return new Date(timestamp).toLocaleDateString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export interface CardDetailsSource {
  article?: { readingMinutes: number } | null;
  content?: string;
  createdAt: number;
  fileName?: string | null;
  fileSize?: number | null;
  fileTextLength?: number | null;
  imageExif?: ImageExif | null;
  linkAuthor?: string | null;
  linkPreviewStatus?: string | null;
  linkPublishedAt?: string | null;
  linkPublisher?: string | null;
  mimeType?: string | null;
  savedAt?: number;
  type?: string;
  updatedAt: number;
  url?: string | null;
}

const PROCESSING_WINDOW_MS = 60_000;

const editedAfterProcessing = (card: {
  createdAt: number;
  updatedAt: number;
}) => card.updatedAt - card.createdAt > PROCESSING_WINDOW_MS;

/** Saving a link you already have moves `savedAt` (and `updatedAt`) to now. */
const savedAgainAt = (card: { createdAt: number; savedAt?: number }) =>
  card.savedAt !== undefined &&
  card.savedAt - card.createdAt > PROCESSING_WINDOW_MS
    ? card.savedAt
    : undefined;

/** An edit date that is only the save again's own write isn't an edit. */
const editedAt = (card: {
  createdAt: number;
  savedAt?: number;
  updatedAt: number;
}) => {
  if (!editedAfterProcessing(card)) {
    return;
  }
  const savedAgain = savedAgainAt(card);
  if (
    savedAgain !== undefined &&
    Math.abs(card.updatedAt - savedAgain) <= PROCESSING_WINDOW_MS
  ) {
    return;
  }
  return card.updatedAt;
};

export interface CardDetailField {
  label: string;
  value: string;
}

const present = (fields: Array<{ label: string; value?: string | null }>) =>
  fields.filter((field): field is CardDetailField =>
    Boolean(field.value?.trim())
  );

export const keyDetailLabels = (t: CardDetailsTranslator) =>
  new Set([t("added"), t("savedAgain"), t("fileSize")]);

export function getCardDetailSections(
  card: CardDetailsSource,
  {
    exif,
    locale = US_ENGLISH_LOCALE,
    t,
  }: { exif: ExifTranslator; locale?: string; t: CardDetailsTranslator }
) {
  const linkPreview =
    card.linkPreviewStatus === "success"
      ? {
          author: card.linkAuthor,
          publishedAt: card.linkPublishedAt ?? undefined,
          publisher: card.linkPublisher,
        }
      : undefined;
  const savedAgain = savedAgainAt(card);
  const edited = editedAt(card);
  return {
    details: present([
      { label: t("added"), value: formatCardDate(card.createdAt, locale) },
      {
        label: t("savedAgain"),
        value:
          savedAgain === undefined
            ? undefined
            : formatCardDate(savedAgain, locale),
      },
      {
        label: t("edited"),
        value:
          edited === undefined ? undefined : formatCardDate(edited, locale),
      },
      {
        label: t("readingTime"),
        value: card.article
          ? t("readingMinutes", {
              minutes: Math.max(1, Math.round(card.article.readingMinutes)),
            })
          : undefined,
      },
      { label: t("fileName"), value: card.fileName },
      {
        label: t("fileSize"),
        value: card.fileSize ? formatBytes(card.fileSize, locale) : undefined,
      },
      { label: t("fileType"), value: card.mimeType },
      {
        label: t("text"),
        value: card.fileTextLength
          ? t("extractedText", { count: card.fileTextLength })
          : undefined,
      },
    ]),
    source: present([
      { label: t("author"), value: linkPreview?.author },
      { label: t("publisher"), value: linkPreview?.publisher },
      {
        label: t("published"),
        value: formatPublishedDate(linkPreview?.publishedAt, locale),
      },
    ]),
    camera:
      card.type === "image"
        ? formatExifFields(card.imageExif ?? undefined, exif, locale)
        : [],
  };
}
