import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import {
  Media,
  mediaOf,
  Refreshed,
  RefreshMedia,
  refreshable,
  refreshed,
} from "./freshMedia";

const Message = Schema.Union([
  Refreshed,
  Schema.TaggedStruct("SourceChanged", {}),
  Schema.TaggedStruct("Failed", {}),
]);

/** A card's picture that asks for a fresh signed URL once, then goes blank. */
export const MediaImage = Html.component({
  name: "MediaImage",
  props: Schema.Struct({
    alt: Schema.String,
    cardId: Schema.String,
    class: Schema.String,
    height: Schema.Number,
    lazy: Schema.Boolean,
    src: Schema.String,
    width: Schema.Number,
  }),
  model: Media,
  message: Message,
}).make({
  init: ($) => mediaOf($.props.src),
  onPropsChange: (props, previous) =>
    props.src === previous.src ? undefined : { _tag: "SourceChanged" },
  update: ($, message) => {
    switch (message._tag) {
      case "SourceChanged":
        return mediaOf($.props.src);
      case "Refreshed":
        return refreshed($.model, message);
      default: {
        const { cardId } = $.props;
        const { src } = $.model;
        return src && refreshable($.model, cardId)
          ? $.evolve({ retried: true }).run(
              RefreshMedia.make({ cardId, url: src })
            )
          : $.evolve({ failed: true });
      }
    }
  },
  view: (h, media) => {
    const p = h.props;
    return media.failed || !media.src
      ? h.span.attr("aria-hidden", "true").class("block h-full w-full")
      : h.img
          .attrs({
            alt: p.alt,
            height: String(p.height),
            loading: p.lazy ? "lazy" : undefined,
            src: media.src,
            width: String(p.width),
          })
          .class(p.class)
          .on("error", { _tag: "Failed" });
  },
});
