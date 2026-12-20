import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { linkNoteText } from "@teak/shared/markdownPlainText";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { Effect } from "effect";
import { useState } from "react";
import { useMediaUrlRecovery } from "@/components/media";
import { getFaviconUrl } from "@/components/media/SiteFavicon";
import { EffectView } from "@/components/ui/EffectView";
import type { ClientCard } from "@/lib/cardTypes";
import { openCardLink, opensThroughLinkCheck } from "@/lib/openCardLink";
import { fire } from "@/lib/scoped";
import { US_ENGLISH_LOCALE } from "../../lib/englishTranslators";
import { formatLinkByline } from "../../lib/linkByline";
import { resolveLinkTitle } from "../../lib/linkTitle";
import { shownScreenshotUrl } from "../cards/linkCardImage";
import { LinkPreviewView } from "./LinkPreviewView";

function formatFactValue(value: string, locale: string | undefined) {
  const trimmed = value.trim();
  if (/^\d{5,}$/.test(trimmed)) {
    return Number(trimmed).toLocaleString(locale);
  }
  return value;
}

export interface LinkPreviewThumbnail {
  onFile: (file: File) => void;
  uploadingPreviewUrl?: string;
}

const NOTE_MAX_LENGTH = 4000;

export interface LinkPreviewLinkState {
  checkedAt: number;
  outcome: "dead";
}

interface LinkPreviewProps {
  card: ClientCard;
  linkState?: LinkPreviewLinkState | null;
  showScreenshot?: boolean;
  thumbnail?: LinkPreviewThumbnail;
}

export function LinkPreview({
  card,
  linkState,
  showScreenshot = false,
  thumbnail,
}: LinkPreviewProps) {
  const t = useTranslations("cardPreviews.link");
  const tLinkTitle = useTranslations("lib.linkTitle");
  const tByline = useTranslations("lib.linkByline");
  const locale = useIntlLocale();
  const bylineLocale = useIntlLocale(US_ENGLISH_LOCALE);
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
    tLinkTitle
  );
  const linkDescription = linkPreview?.description || card.metadataDescription;
  const note = linkNoteText(card.content, {
    maxLength: NOTE_MAX_LENGTH,
    title: linkTitle,
  });
  const linkImage = card.linkPreviewImageUrl;
  const [failedImageUrls, setFailedImageUrls] = useState<string[]>([]);
  const linkMedia = card.linkPreviewMedia ?? [];

  const hostname = urlHostForDisplay(card.url);
  const byline = formatLinkByline(
    {
      author: linkPreview?.author,
      hostname,
      publishedAt: linkPreview?.publishedAt,
      publisher: linkPreview?.publisher,
    },
    tByline,
    bylineLocale
  );
  const screenshotUrl = showScreenshot ? shownScreenshotUrl(card) : undefined;
  const previewImages = [
    {
      alt: t("openGraphAlt"),
      url: linkImage,
    },
    {
      alt: t("screenshotAlt"),
      url: screenshotUrl,
    },
  ];
  const previewImage = previewImages.find(
    (image): image is typeof image & { url: string } =>
      Boolean(image.url) && !failedImageUrls.includes(image.url ?? "")
  );

  const media = useMediaUrlRecovery({
    cardId: card.id,
    src: previewImage?.url,
  });
  const upload = thumbnail?.uploadingPreviewUrl;
  const alt = card.thumbnailOverridden
    ? t("imageAlt")
    : (previewImage?.alt ?? "");
  const archiveHint =
    linkState?.outcome === "dead"
      ? t("archivedCopyTooltip", {
          date: new Intl.DateTimeFormat(locale, {
            day: "numeric",
            month: "short",
            year: "numeric",
          }).format(linkState.checkedAt),
        })
      : null;
  return (
    <EffectView
      component={LinkPreviewView}
      onEmit={(event) => {
        switch (event._tag) {
          case "Open":
            openCardLink(card);
            break;
          case "File":
            thumbnail?.onFile(event.file);
            break;
          case "Failed": {
            const original = previewImage?.url;
            if (original && event.src === media.src) {
              fire(
                Effect.tap(media.retry(event.src), (retrying) =>
                  Effect.sync(() => {
                    if (!retrying) {
                      setFailedImageUrls((urls) => [...urls, original]);
                    }
                  })
                )
              );
            }
            break;
          }
          default:
            break;
        }
      }}
      props={{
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
        addImage: thumbnail ? t("addImage") : null,
        uploading: Boolean(upload),
        src: upload || media.src || null,
        alt: upload ? t("uploadingAlt") : alt,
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
      }}
    />
  );
}
