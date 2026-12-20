import { inferFileFormat } from "@teak/shared/fileFormats";
import { hexToRgb } from "@teak/shared/utils/colorUtils";
import type { CSSProperties } from "react";
import { processingStage } from "@/lib/cardTypes";
import { formatClockTime } from "@/lib/clockTime";
import { startsWithTable } from "@/lib/markdownToPlainText";

const CARD_RINGS =
  "group-has-[[data-slot=card]:focus-visible]/card:ring-2 group-has-[[data-slot=card]:focus-visible]/card:ring-ring group-has-[[data-slot=card]:focus-visible]/card:ring-offset-2 group-has-[[data-slot=card]:focus-visible]/card:ring-offset-background group-data-[selected]/card:ring-2 group-data-[selected]/card:ring-primary! group-data-[selected]/card:ring-offset-2 group-data-[selected]/card:ring-offset-background";

const ROW_HEIGHT = "h-(--card-tile-height)";

export const CARD_FRAME = `relative w-full overflow-hidden rounded-xl border border-border/80 bg-card transition-colors duration-200 group-hover/card:border-foreground/20 ${CARD_RINGS}`;

export const CARD_TILE = `${CARD_FRAME} aspect-[4/3] ${ROW_HEIGHT}`;

export const CARD_PREVIEW = `relative aspect-[4/3] w-full overflow-hidden ${ROW_HEIGHT}`;

export const MEDIA_SURFACE = `relative w-full overflow-hidden ${ROW_HEIGHT} rounded-xl bg-(--tile-color,var(--color-muted)) outline-1 outline-black/5 -outline-offset-1 dark:outline-white/10 ${CARD_RINGS}`;

const PICTURE_TYPES = new Set(["image", "video", "link"]);

/**
 * The colour a picture tile paints before its picture arrives: the card's
 * main colour, as `--tile-color` for the tile's surface.
 */
export const tileColorStyle = (card: {
  colors?: readonly { hex: string }[] | null;
  type?: string;
}): CSSProperties | undefined => {
  const hex = card.colors?.[0]?.hex;
  return hex && card.type && PICTURE_TYPES.has(card.type)
    ? ({ "--tile-color": hex } as CSSProperties)
    : undefined;
};

export const CARD_BADGE =
  "pointer-events-none absolute bottom-2.5 left-2.5 flex h-[22px] max-w-[calc(100%-1.25rem)] items-center gap-1.5 truncate whitespace-nowrap rounded-full bg-gray-950/60 px-2 font-semibold text-[11.5px] text-white tabular-nums tracking-[0.01em] backdrop-blur-md";

export const CARD_MARK =
  "flex size-6 items-center justify-center rounded-full bg-background/90 shadow-sm ring-1 ring-black/5 backdrop-blur-md dark:ring-white/10 [&_svg]:size-3";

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

const MAX_NOTE_PREVIEW_SOURCE = 4000;

export function splitNotePreview(content?: string | null): {
  body: string;
  heading?: string;
} {
  const source = (content ?? "").slice(0, MAX_NOTE_PREVIEW_SOURCE).trim();
  const breakAt = source.search(/\n\s*\n|\n/);
  if (breakAt === -1 || startsWithTable(source)) {
    return { body: source };
  }
  const heading = source.slice(0, breakAt).trim();
  const body = source.slice(breakAt).trim();
  return body ? { heading, body } : { body: heading };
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
