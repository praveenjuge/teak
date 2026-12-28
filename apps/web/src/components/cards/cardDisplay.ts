import { inferFileFormat } from "@teak/shared/files/fileFormats";
import { hexToRgb } from "@teak/shared/utils/colorUtils";
import { processingStage } from "@/lib/cardTypes";
import { formatClockTime } from "@/lib/clockTime";

const CARD_RINGS = "tile-rings";

const ROW_HEIGHT = "tile-row-height";

export const CARD_FRAME = `tile-frame ${CARD_RINGS}`;

export const CARD_TILE = `${CARD_FRAME} tile-ratio ${ROW_HEIGHT}`;

export const CARD_PREVIEW = `tile-preview ${ROW_HEIGHT}`;

export const MEDIA_SURFACE = `media-surface ${ROW_HEIGHT} media-surface-color ${CARD_RINGS}`;

const PICTURE_TYPES = new Set(["image", "video", "link"]);

/** The colour a picture tile paints before its picture arrives. */
export const tileColor = (card: {
  colors?: readonly { hex: string }[] | null;
  type?: string;
}): string | undefined => {
  const hex = card.colors?.[0]?.hex;
  return hex && card.type && PICTURE_TYPES.has(card.type) ? hex : undefined;
};

export const CARD_BADGE = "tile-badge";

export const CARD_MARK = "tile-mark";

const MIN_MEDIA_RATIO = 3 / 4;
const MAX_MEDIA_RATIO = 16 / 9;

/**
 * An image or video keeps its own shape in the grid, between portrait 3:4
 * and widescreen 16:9, so a very tall or very wide one can't take over.
 */
export function mediaAspectRatio(
  width: number | undefined,
  height: number | undefined,
  fallback: number
): number {
  const ratio =
    width && height && width > 0 && height > 0 ? width / height : fallback;
  return Math.min(Math.max(ratio, MIN_MEDIA_RATIO), MAX_MEDIA_RATIO);
}

export function getFileFormatBadge(
  fileName?: string | null,
  mimeType?: string | null
): string | undefined {
  if (!fileName) {
    return;
  }
  const format = inferFileFormat({ fileName, mimeType });
  const extension =
    format?.extension.split(".").pop() ??
    (fileName.includes(".") ? fileName.split(".").pop() : undefined);
  if (!extension || extension.length > 5) {
    return;
  }
  return extension.toUpperCase();
}

export function readableTextOn(hex: string): "black" | "white" {
  const rgb = hexToRgb(hex);
  if (!rgb) {
    return "black";
  }
  const channel = (value: number) => {
    const s = value / 255;
    return s <= 0.039_28 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
  return luminance > 0.179 ? "black" : "white";
}

export function formatDuration(seconds?: number | null): string | undefined {
  if (
    typeof seconds !== "number" ||
    !Number.isFinite(seconds) ||
    seconds <= 0
  ) {
    return;
  }
  return formatClockTime(seconds);
}

/**
 * Whether the card is still being processed. A link's saved copy is quiet
 * background work that never holds a card up, so its stage doesn't count.
 */
export function isCardProcessing(card: {
  processingStatus?: Record<string, unknown> | null;
}): boolean {
  return Object.keys(card.processingStatus ?? {}).some((stage) => {
    const status = processingStage(card, stage)?.status;
    return (
      stage !== "archive" && (status === "pending" || status === "in_progress")
    );
  });
}
