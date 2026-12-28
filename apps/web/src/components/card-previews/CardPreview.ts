import { isFileUnreadable } from "@teak/shared/cards/processingStatus";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { CardLayout } from "@/components/card-modal/cardModalFrame";
import { dataOf, skipToken } from "@/lib/appStore/store";
import { shareQueries } from "@/lib/appStore/ui";
import { OpenedCard } from "@/lib/cardSchema";
import { isGifCard } from "@/lib/cardTypes";
import { I18n } from "@/lib/i18n";
import { OpenOriginal } from "@/lib/openOriginal";
import { cardQueries } from "@/lib/queries/cards";
import { AudioPreview, audioPreviewProps } from "./AudioPreview";
import { DocumentPreview } from "./DocumentPreview";
import {
  gifPreviewProps,
  ImagePreview,
  imagePreviewProps,
} from "./ImagePreview";
import { LinkPart, LinkPreview } from "./LinkPreview";
import { linkPreviewProps } from "./linkPreviewProps";
import { Palette } from "./Palette";
import { QuotePreview } from "./QuotePreview";
import { EditorCardLinks, TextPreview, textEvents } from "./TextPreview";
import { VideoPreview, videoPreviewProps } from "./VideoPreview";

/** Whether a link still works, asked for the card with this id. */
const LinkCheck = shareQueries("LinkCheck", (cardId: string) =>
  cardQueries.linkCheck(cardId ? { cardId } : skipToken)
);

export const previewProps = {
  canReplaceImage: Schema.Boolean,
  card: OpenedCard,
  cardLinks: Schema.optional(EditorCardLinks),
  /** The card's text with any edits not saved yet. */
  content: Schema.String,
  /** What of a link shows here; other cards always show whole. */
  linkPart: LinkPart,
  uploadingPreviewUrl: Schema.NullOr(Schema.String),
};

export const previewEvents = {
  ...textEvents,
  DroppedImage: { file: Schema.instanceOf(File) },
};
const Events = UiSchema.TaggedEnum(previewEvents);
const Message = UiSchema.TaggedEnum({ ...previewEvents, ClickedLink: {} });

/** The open card itself, as its type shows it. */
export const CardPreview = Html.component({
  name: "CardPreview",
  props: Schema.Struct({ ...previewProps, layout: CardLayout }),
  model: Schema.Null,
  message: Message,
  events: Events,
  reads: {
    i18n: I18n,
    linkCheck: {
      provider: LinkCheck,
      select: (_model, { card }) =>
        card.type === "link" && card.archive && !card.isDeleted ? card.id : "",
    },
  },
}).make({
  init: () => null,
  update: ($, event) =>
    event._tag === "ClickedLink"
      ? $.run(OpenOriginal.make({ card: $.props.card }))
      : $.emit(event),
  view: (h) => {
    const {
      canReplaceImage,
      card,
      cardLinks,
      content,
      layout,
      linkPart,
      uploadingPreviewUrl,
    } = h.props;
    const { i18n, linkCheck } = h.reads;
    const readOnly = Boolean(card.isDeleted);
    const preview = () => {
      if (isFileUnreadable(card.processingStatus)) {
        return h.p
          .attr("role", "status")
          .class("text-muted-foreground self-center text-center text-sm")
          .children(i18n.t("cards.body")("fileUnreadable"));
      }
      switch (card.type) {
        case "text":
          return TextPreview(h, {
            onEmit: (event) => event,
            props: { cardLinks, readOnly, value: content },
          });
        case "quote":
          return QuotePreview(h, {
            onEmit: ({ value }) => Message.ChangedContent({ value }),
            props: { readOnly, value: content },
          });
        case "link": {
          const check = dataOf(linkCheck);
          return LinkPreview(h, {
            onEmit: {
              File: ({ file }) => Message.DroppedImage({ file }),
              Open: () => Message.ClickedLink(),
            },
            props: linkPreviewProps(card, {
              canReplaceImage,
              checkedDeadAt: check?.outcome === "dead" ? check.checkedAt : null,
              i18n,
              part: linkPart,
              uploadingPreviewUrl,
            }),
          });
        }
        case "image":
          return ImagePreview(h, { props: imagePreviewProps(card, i18n) });
        case "video": {
          const { fileUrl } = card;
          if (!fileUrl) {
            return null;
          }
          return isGifCard(card)
            ? ImagePreview(h, { props: gifPreviewProps(card, fileUrl, i18n) })
            : VideoPreview(h, {
                props: videoPreviewProps(card, fileUrl, i18n),
              });
        }
        case "audio":
          return AudioPreview(h, {
            props: audioPreviewProps(card, i18n.t("cardPreviews.audio")),
          });
        case "document":
          return DocumentPreview(h, { props: { card, layout } });
        case "palette":
          return Palette(h, { props: { card } });
        default:
          return h.div.class("whitespace-pre-wrap").children(card.content);
      }
    };
    return h.div.class("contents").children(preview());
  },
});
