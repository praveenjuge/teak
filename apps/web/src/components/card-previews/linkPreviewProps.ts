import { linkNoteText } from "@teak/shared/text/markdownPlainText";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import type { ClientCard } from "@/lib/cardTypes";
import type { Translations } from "@/lib/i18n";
import { opensThroughLinkCheck } from "@/lib/openCardLink";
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
          description: card.linkPreviewDescription,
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

  const screenshotUrl = shownScreenshotUrl(card);
  const replaced = card.thumbnailOverridden ? t("imageAlt") : undefined;
  const images = [
    { alt: replaced ?? t("openGraphAlt"), url: linkImage },
    { alt: replaced ?? t("screenshotAlt"), url: screenshotUrl },
  ].filter((image): image is { alt: string; url: string } =>
    Boolean(image.url)
  );
  const archived = opensThroughLinkCheck(card);
  const formatDate = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  let archiveHint: string | null = null;
  if (card.goneAt) {
    archiveHint = t(archived ? "goneTooltipCopy" : "goneTooltip", {
      date: formatDate.format(card.goneAt),
    });
  } else if (checkedDeadAt !== null) {
    archiveHint = t("archivedCopyTooltip", {
      date: formatDate.format(checkedDeadAt),
    });
  }
  return {
    cardId: card.id,
    part,
    title: linkTitle,
    description: linkDescription || null,
    note: note || null,
    href: sanitizeExternalUrl(card.url) ?? null,
    archived,
    archiveHint,
    archiveLabel: t(card.goneAt ? "gone" : "archivedCopy"),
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
