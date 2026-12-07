import { useState } from "react";
import type { CardWithUrls } from "./types";

interface ImageSize {
  height: number;
  width: number;
}

export interface LinkCardImage {
  size?: ImageSize;
  src: string;
}

const sizeOf = (width: unknown, height: unknown): ImageSize | undefined =>
  typeof width === "number" && typeof height === "number"
    ? { width, height }
    : undefined;

const stringOrUndefined = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/**
 * The link's screenshot, unless it shows next to nothing: a near-blank page
 * reads as an empty grey image, and the tile's text layout or the side
 * panel's details say more. Tiles and the side panel both use this.
 */
export function shownScreenshotUrl(
  card: Pick<CardWithUrls, "screenshotLowDetail" | "screenshotUrl">
): string | undefined {
  return card.screenshotLowDetail
    ? undefined
    : stringOrUndefined(card.screenshotUrl);
}

export function resolveLinkCardImage(
  card: CardWithUrls,
  useScreenshot: boolean
): LinkCardImage | undefined {
  // A picture someone chose replaces the page's own pictures.
  const media = card.thumbnailOverridden ? [] : (card.linkPreviewMedia ?? []);
  const attachedMedia =
    media.find((item) => item.type === "image") ??
    media.find(
      (item) => item.type === "video" && typeof item.posterUrl === "string"
    );
  const primaryUrl =
    attachedMedia?.type === "image"
      ? attachedMedia.url
      : (attachedMedia?.posterUrl ?? card.linkPreviewImageUrl);

  const attachedSize =
    attachedMedia?.type === "image"
      ? sizeOf(attachedMedia.width, attachedMedia.height)
      : sizeOf(attachedMedia?.posterWidth, attachedMedia?.posterHeight);
  const previewSize = card.linkPreviewImageSize ?? undefined;

  const primary: LinkCardImage | undefined = primaryUrl
    ? { size: attachedSize ?? previewSize, src: primaryUrl }
    : undefined;
  const screenshotUrl = shownScreenshotUrl(card);
  const screenshot: LinkCardImage | undefined = screenshotUrl
    ? { size: card.screenshotSize ?? undefined, src: screenshotUrl }
    : undefined;

  if (!useScreenshot && primary?.size) {
    return primary;
  }
  if (screenshot?.size) {
    return screenshot;
  }
  return useScreenshot ? screenshot : (primary ?? screenshot);
}

export function useLinkCardImage(card: CardWithUrls): {
  image: LinkCardImage | undefined;
  onImageError: (failedUrl: string) => void;
} {
  const [useScreenshot, setUseScreenshot] = useState(false);
  const image =
    card.type === "link"
      ? resolveLinkCardImage(card, useScreenshot)
      : undefined;
  const screenshotUrl = stringOrUndefined(card.screenshotUrl);

  // When the screenshot fails too, the image shows its blank fallback.
  const onImageError = (failedUrl: string) => {
    if (!useScreenshot && screenshotUrl && failedUrl !== screenshotUrl) {
      setUseScreenshot(true);
    }
  };

  return { image, onImageError };
}
