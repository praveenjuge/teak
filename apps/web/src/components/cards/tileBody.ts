import type { TeakTranslator } from "@teak/shared/i18n";
import type { CardTileText } from "@teak/shared/cards/cardTileText";
import { gridImageSrcSet } from "@teak/shared/files/images";
import { formatLinkPrice } from "@teak/shared/cards/price";
import { isFileUnreadable } from "@teak/shared/cards/processingStatus";
import {
  hostForDisplay,
  normalizeUrlHost,
  urlHostForDisplay,
} from "@teak/shared/utils/urlHost";
import { isGifCard } from "@/lib/cardTypes";
import { getFaviconUrl } from "../media/faviconUrl";
import { getWaveformBarHeights } from "./audioWaveBars";
import {
  formatDuration,
  getFileFormatBadge,
  mediaAspectRatio,
} from "./cardDisplay";
import type { TileBody } from "./drawTile";
import type { LinkCardImage } from "./linkCardImage";
import type { TilePicture } from "./tilePicture";
import type { CardWithUrls } from "./types";

const URL_SCHEME_REGEX = /^https?:\/\/(www\.)?/;
const WIDE_IMAGE = 1.4;
const PAGE_RATIO = 3 / 4;
const MAX_COLORS = 12;

export interface TileSource {
  readonly src?: string;
  readonly srcSet?: string;
}

/** The picture a card's tile asks for, before any recovery. */
export const tileSource = (
  card: CardWithUrls,
  linkImage: LinkCardImage | undefined
): TileSource => {
  const inGrid = (src: string | null | undefined): TileSource =>
    src ? { src, srcSet: gridImageSrcSet(src) } : {};
  switch (card.type) {
    case "image": {
      const compact = card.compactUrl;
      const { src, srcSet } = inGrid(
        card.thumbnailUrl ?? compact ?? card.fileUrl
      );
      return {
        src,
        srcSet:
          srcSet ??
          (src && compact && compact !== src
            ? `${compact} 256w, ${src} 512w`
            : undefined),
      };
    }
    case "video":
      return isGifCard(card) && card.fileUrl
        ? { src: card.fileUrl }
        : inGrid(card.thumbnailUrl);
    case "document":
      return inGrid(card.thumbnailUrl);
    case "link":
      return inGrid(linkImage?.src);
    default:
      return {};
  }
};

/** The strip of frames a video's tile scrubs through, when it has one. */
export const tileStrip = (card: CardWithUrls) => {
  const scrub = card.type === "video" ? card.videoScrub : undefined;
  return scrub?.url && Number.isFinite(scrub.frames) && scrub.frames >= 1
    ? { ...scrub, url: scrub.url }
    : undefined;
};

export interface TileInput {
  readonly card: CardWithUrls;
  readonly isPriority: boolean;
  readonly linkImage: LinkCardImage | undefined;
  readonly linkTitle: string;
  /** The picture as it stands: null once it can't load. */
  readonly media: { readonly src?: string | null; readonly srcSet?: string };
  readonly sizes: string;
  readonly stripUrl: string | undefined;
  readonly t: {
    readonly body: TeakTranslator<"cards.body">;
    readonly match: TeakTranslator<"cards.highlightMatch">;
    readonly previews: TeakTranslator<"cards.previews">;
  };
  readonly words: CardTileText;
}

/** What `CardTile` draws for a card. */
export const tileBody = (input: TileInput): TileBody => {
  const { card, isPriority, linkImage, media, sizes, t, words } = input;
  const width = card.fileWidth ?? undefined;
  const height = card.fileHeight ?? undefined;
  const body = words.body || card.fileName || null;
  const host = normalizeUrlHost(card.sourceUrl);
  const source = host ? hostForDisplay(host) : null;
  const picture = (
    alt: string,
    size: { height?: number; width?: number } = {}
  ): TilePicture | null =>
    media.src === undefined
      ? null
      : {
          alt,
          height: size.height ?? 512,
          priority: isPriority,
          sizes,
          src: media.src,
          srcSet: media.srcSet ?? null,
          width: size.width ?? 512,
        };

  if (isFileUnreadable(card.processingStatus)) {
    return {
      _tag: "Note",
      body: t.body("fileUnreadable"),
      empty: t.body("emptyNote"),
      heading: card.fileName ?? null,
      rows: null,
      source: null,
    };
  }
  switch (card.type) {
    case "text":
      return {
        _tag: "Note",
        body,
        empty: t.body("emptyNote"),
        heading: words.heading || null,
        rows: words.rows ?? null,
        source,
      };
    case "quote":
      return { _tag: "Quote", body: words.body ?? null, source };
    case "image":
      return {
        _tag: "Image",
        color: card.colors?.[0]?.hex ?? null,
        picture: picture(card.content ?? t.previews("imageAlt"), {
          height,
          width,
        }),
        ratio: mediaAspectRatio(width, height, 4 / 3),
        under: card.localPreviewUrl ?? null,
      };
    case "video": {
      const isGif = isGifCard(card) && Boolean(card.fileUrl);
      const strip = isGif ? undefined : tileStrip(card);
      const playable = isGif ? undefined : card.fileUrl;
      return {
        _tag: "Video",
        duration: formatDuration(card.fileDuration) ?? null,
        hover: strip
          ? {
              frameHeight: strip.frameHeight,
              frames: strip.frames,
              frameWidth: strip.frameWidth,
              url: input.stripUrl ?? strip.url,
            }
          : (playable && { video: playable }) || null,
        isGif,
        picture: isGif
          ? picture(t.previews("gifPreview"), {
              height: height ?? 480,
              width: width ?? 640,
            })
          : picture(t.previews("videoThumbnail")),
        ratio: mediaAspectRatio(width, height, 16 / 9),
        // Only a GIF's local copy is a picture.
        under: (isGif && card.localPreviewUrl) || null,
      };
    }
    case "audio":
      return {
        _tag: "Audio",
        duration: formatDuration(card.fileDuration) ?? null,
        heights: getWaveformBarHeights(card.id, card.audioWaveform?.grid),
      };
    case "document": {
      const title = card.fileName || card.content || "";
      return {
        _tag: "Document",
        format: getFileFormatBadge(card.fileName, card.mimeType) ?? null,
        picture: picture(
          title
            ? t.previews("documentPreviewOf", { fileName: title })
            : t.previews("documentPreview")
        ),
        // A page taller than 3:4 crops from the bottom instead of pushing
        // its top out of the tile.
        ratio: Math.max(
          width && height ? width / height : PAGE_RATIO,
          PAGE_RATIO
        ),
        title,
      };
    }
    case "link":
      return linkBody(input, picture(input.linkTitle), linkImage?.size);
    case "palette":
      if (card.colors?.length) {
        return {
          _tag: "Palette",
          colors: card.colors.slice(0, MAX_COLORS).map(({ hex }) => hex),
        };
      }
      break;
    default:
      break;
  }
  return { _tag: "Plain", body };
};

const linkBody = (
  { card, linkTitle, t }: TileInput,
  picture: TilePicture | null,
  size: LinkCardImage["size"]
): TileBody => {
  const host = urlHostForDisplay(card.url);
  const { highlightMatch: match, linkPrice: price } = card;
  return {
    _tag: "Link",
    match: match
      ? {
          after: match.text.slice(match.matchEnd),
          before: match.text.slice(0, match.matchStart),
          label: t.match(match.field),
          marked: match.text.slice(match.matchStart, match.matchEnd),
          note: match.field === "note",
        }
      : null,
    picture,
    price: price
      ? formatLinkPrice({
          amount: price.amount,
          ...(price.currency ? { currency: price.currency } : {}),
        })
      : null,
    ratio: mediaAspectRatio(size?.width, size?.height, 4 / 3),
    site: host ? { host, icon: getFaviconUrl(host) ?? null } : null,
    title:
      linkTitle === card.url
        ? linkTitle.replace(URL_SCHEME_REGEX, "")
        : linkTitle,
    wide: Boolean(
      size && size.height > 0 && size.width / size.height > WIDE_IMAGE
    ),
  };
};
