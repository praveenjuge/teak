import type { CardTileText, TileTask } from "@teak/shared/cards/cardTileText";
import { doneActionLabel } from "@teak/shared/cards/linkCategories";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { linkCardTitle } from "@/lib/cardTypes";
import { I18n } from "@/lib/i18n";
import { type MarkdownTools, roughTileText } from "@/lib/markdownLater";
import { MarkdownReader } from "@/lib/markdownReader";
import {
  Media,
  mediaOf,
  RefreshMedia,
  refreshable,
  refreshed,
} from "../media/freshMedia";
import { drawTile, Ticked, TileMessage } from "./drawTile";
import { resolveLinkCardImage } from "./linkCardImage";
import { tileBody, tileSource, tileStrip } from "./tileBody";
import { type CardWithUrls, isOptimisticCard } from "./types";

/** A card as the lists hold it, compared by value. */
export const TileCard = Schema.declare(
  (value: unknown): value is CardWithUrls =>
    typeof value === "object" && value !== null && "id" in value
);

const linkImageOf = (card: CardWithUrls, useScreenshot: boolean) =>
  card.type === "link" ? resolveLinkCardImage(card, useScreenshot) : undefined;

const pictureOf = (card: CardWithUrls, useScreenshot: boolean) =>
  tileSource(card, linkImageOf(card, useScreenshot));

const keyOf = (card: CardWithUrls) => {
  const { src, srcSet } = pictureOf(card, false);
  const screenshot = pictureOf(card, true).src;
  return [src, srcSet, screenshot, tileStrip(card)?.url].join(" ");
};

const start = (card: CardWithUrls) => ({
  failedIcon: null,
  picture: mediaOf(pictureOf(card, false).src),
  strip: mediaOf(tileStrip(card)?.url),
  useScreenshot: false,
});

/** A card's words, worked out here when it came without them. */
const tileWords = (
  { content, tileText, type }: CardWithUrls,
  markdown: MarkdownTools | null
): CardTileText =>
  tileText ??
  (markdown
    ? (markdown.cardTileText({ content, type }) ?? {})
    : roughTileText({ content, type }));

/** The tasks a card's tile shows. The keys 1 to 9 tick the first nine. */
export const tileTasks = (...args: Parameters<typeof tileWords>): TileTask[] =>
  tileWords(...args).rows?.filter((row) => "line" in row) ?? [];

/**
 * What a card shows, wherever its tile stands. A picture that won't load
 * asks for a fresh signed URL once; a link then tries its screenshot.
 */
export const CardTile = Html.component({
  name: "CardTile",
  props: Schema.Struct({
    card: TileCard,
    /** Near the top of the page: its picture loads at once. */
    isPriority: Schema.Boolean,
    /** Shows whether it's a favorite, or done. */
    marked: Schema.Boolean,
    sizes: Schema.String,
    /** Whether a press on a task's box ticks it. */
    tickable: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({
    failedIcon: Schema.NullOr(Schema.String),
    picture: Media,
    strip: Media,
    useScreenshot: Schema.Boolean,
  }),
  message: TileMessage,
  events: Ticked,
  reads: {
    i18n: I18n,
    markdown: {
      provider: MarkdownReader,
      select: (_model, { card }) => !card.tileText,
    },
  },
}).make({
  init: ($) => start($.props.card),
  // A card whose picture changed gets to try again.
  onPropsChange: ({ card }, previous) =>
    card === previous.card || keyOf(card) === keyOf(previous.card)
      ? undefined
      : { _tag: "SourceChanged" },
  update: ($, message) => {
    const { card } = $.props;
    const { picture, strip, useScreenshot } = $.model;
    const canUseScreenshot = (url: string) =>
      card.type === "link" &&
      !useScreenshot &&
      Boolean(card.screenshotUrl) &&
      url !== card.screenshotUrl;
    const failed = (url: string) =>
      canUseScreenshot(url)
        ? $.evolve({
            picture: mediaOf(pictureOf(card, true).src),
            useScreenshot: true,
          })
        : $.evolve({ picture: { ...picture, failed: true } });
    switch (message._tag) {
      case "SourceChanged":
        return start(card);
      case "Ticked":
        return $.emit(message);
      case "IconFailed":
        return $.evolve({ failedIcon: message.icon });
      case "Refreshed": {
        const { failedUrl, url } = message;
        if (failedUrl === strip.src) {
          return $.evolve({ strip: refreshed(strip, message) });
        }
        if (!picture.retried || picture.given === null) {
          return $.model;
        }
        return url
          ? $.evolve({ picture: { ...picture, src: url } })
          : failed(failedUrl);
      }
      default: {
        const { url } = message;
        const isStrip = url === strip.src;
        // The URL that failed can be one of the `srcset`, not `src`.
        const media = { ...(isStrip ? strip : picture), src: url };
        if (!refreshable(media, isOptimisticCard(card.id) ? null : card.id)) {
          return isStrip ? $.model : failed(url);
        }
        const retried = isStrip
          ? $.evolve({ strip: { ...strip, retried: true } })
          : $.evolve({ picture: { ...picture, retried: true } });
        return retried.run(
          RefreshMedia.make({
            cardId: card.id,
            // A screenshot too plain to show is no fallback.
            hasFallback:
              !isStrip &&
              canUseScreenshot(url) &&
              Boolean(pictureOf(card, true).src),
            url,
          })
        );
      }
    }
  },
  view: (h, { failedIcon, picture, strip, useScreenshot }) => {
    const { card, isPriority, marked, sizes, tickable = false } = h.props;
    const { t } = h.reads.i18n;
    const source = pictureOf(card, useScreenshot);
    const words = tileWords(card, h.reads.markdown);
    const body = tileBody({
      card,
      isPriority,
      linkImage: linkImageOf(card, useScreenshot),
      linkTitle: linkCardTitle(card, t("lib.linkTitle")),
      media: picture.failed
        ? { src: null }
        : {
            src: picture.src ?? undefined,
            // A fresh URL replaces the ones signed alongside the first.
            srcSet: picture.src === source.src ? source.srcSet : undefined,
          },
      sizes,
      stripUrl: strip.src ?? undefined,
      t: {
        body: t("cards.body"),
        match: t("cards.highlightMatch"),
        previews: t("cards.previews"),
      },
      words,
    });
    return drawTile(
      h,
      body,
      {
        done:
          marked && card.completedAt
            ? t("cards")("link.markedAs", {
                verb: doneActionLabel(card.linkCategory),
              })
            : null,
        favorited: marked && Boolean(card.isFavorited),
        gone: marked && card.goneAt ? t("cardPreviews.link")("gone") : null,
      },
      failedIcon,
      tickable
    );
  },
});
