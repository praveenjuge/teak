import { linkNoteText } from "@teak/shared/markdownPlainText";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { getFaviconUrl } from "@/components/media/faviconUrl";
import type { ClientCard } from "@/lib/cardTypes";
import type { Translations } from "@/lib/i18n";
import { opensThroughLinkCheck } from "@/lib/openCardLink";
import { US_ENGLISH_LOCALE } from "../../lib/englishTranslators";
import { formatLinkByline } from "../../lib/linkByline";
import { resolveLinkTitle } from "../../lib/linkTitle";
import { shownScreenshotUrl } from "../cards/linkCardImage";
import type { LinkPart } from "./LinkPreview";

function formatFactValue(value: string, locale: string | undefined) {
  const trimmed = value.trim();
  if (/^\d{5,}$/.test(trimmed)) {
    return Number(trimmed).toLocaleString(locale);
  }
  return value;
}

const NOTE_MAX_LENGTH = 4000;

/** What a link's preview shows. */
export function linkPreviewProps(
  card: ClientCard,
  {
    canReplaceImage,
    checkedDeadAt,
    i18n,
    part,
    uploadingPreviewUrl: upload,
  }: {
    canReplaceImage: boolean;
    /** When the link was last found dead, or null while it works. */
    checkedDeadAt: number | null;
    i18n: Translations;
    part: typeof LinkPart.Type;
    uploadingPreviewUrl: string | null;
  }
) {
  const t = i18n.t("cardPreviews.link");
  const locale = i18n.intl;
  const linkPreview =
    card.linkPreviewStatus === "success"
      ? {
          author: card.linkAuthor ?? undefined,
          description: card.linkPreviewDescription,
          publishedAt: card.linkPublishedAt ?? undefined,
          publisher: card.linkPublisher ?? undefined,
          title: card.linkPreviewTitle,
        }
      : undefined;

  const linkTitle = resolveLinkTitle(
    {
      metadataTitle: card.metadataTitle,
      metadataTitleEdited: card.metadataTitleEdited,
      previewTitle: linkPreview?.title,
      url: card.url,
    },
    i18n.t("lib.linkTitle")
  );
  const linkDescription = linkPreview?.description || card.metadataDescription;
  const note = linkNoteText(card.content, {
    maxLength: NOTE_MAX_LENGTH,
    title: linkTitle,
  });
  const linkImage = card.linkPreviewImageUrl;
  const linkMedia = card.linkPreviewMedia ?? [];

  const hostname = urlHostForDisplay(card.url);
  const byline = formatLinkByline(
    {
      author: linkPreview?.author,
      hostname,
      publishedAt: linkPreview?.publishedAt,
      publisher: linkPreview?.publisher,
    },
    i18n.t("lib.linkByline"),
    locale ?? US_ENGLISH_LOCALE
  );
  const screenshotUrl = shownScreenshotUrl(card);
  const replaced = card.thumbnailOverridden ? t("imageAlt") : undefined;
  const images = [
    { alt: replaced ?? t("openGraphAlt"), url: linkImage },
    { alt: replaced ?? t("screenshotAlt"), url: screenshotUrl },
  ].filter((image): image is { alt: string; url: string } =>
    Boolean(image.url)
  );
  const archiveHint =
    checkedDeadAt === null
      ? null
      : t("archivedCopyTooltip", {
          date: new Intl.DateTimeFormat(locale, {
            day: "numeric",
            month: "short",
            year: "numeric",
          }).format(checkedDeadAt),
        });
  return {
    cardId: card.id,
    part,
    title: linkTitle,
    description: linkDescription || null,
    hostname: hostname || null,
    icon: hostname ? (getFaviconUrl(hostname) ?? null) : null,
    byline: byline || null,
    note: note || null,
    href: sanitizeExternalUrl(card.url) ?? null,
    archived: opensThroughLinkCheck(card),
    archiveHint,
    archiveLabel: t("archivedCopy"),
    addImage: canReplaceImage ? t("addImage") : null,
    upload: upload ? { alt: t("uploadingAlt"), url: upload } : null,
    images,
    facts:
      card.linkFacts?.map(({ label, value }) => ({
        label,
        value: formatFactValue(value, locale),
      })) ?? [],
    media: linkMedia.map((item, index) => ({
      video: item.type === "video",
      url: item.url,
      label: t(item.type === "video" ? "attachedVideo" : "attachedMedia", {
        number: index + 1,
      }),
      poster: item.type === "video" ? (item.posterUrl ?? null) : null,
      mime: item.contentType ?? null,
      width: item.width?.toString() ?? null,
      height: item.height?.toString() ?? null,
    })),
  };
}
