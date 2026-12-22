import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import {
  Media,
  mediaOf,
  Refreshed,
  RefreshMedia,
  Resume,
  refreshable,
  refreshed,
  resumeAt,
} from "@/components/media/freshMedia";
import { MediaImage } from "@/components/media/MediaImage";
import { EffectView } from "@/components/ui/EffectView";
import type { ClientCard } from "@/lib/cardTypes";
import { isGifCard } from "@/lib/cardTypes";
import { listen } from "@/lib/scoped";

interface VideoPreviewProps {
  card: ClientCard;
}

const Failed = Schema.TaggedStruct("Failed", {
  playing: Schema.Boolean,
  time: Schema.Number,
});
// A link that expires mid-playback gets a new element, which carries on from
// the moment the old one stopped, once.
const playback = Mount.makeStream(
  "PreviewPlayback",
  { args: { resume: Schema.NullOr(Resume) } },
  (video: HTMLVideoElement, { resume }) =>
    Stream.callback<typeof Failed.Type>((queue) =>
      Effect.gen(function* () {
        // Error events don't bubble from the source element.
        yield* listen(
          video,
          "error",
          () => {
            Queue.offerUnsafe(
              queue,
              Failed.make({ playing: !video.paused, time: video.currentTime })
            );
          },
          { capture: true }
        );
        let pending = resume;
        yield* listen(video, "loadedmetadata", () => {
          if (pending) {
            Effect.runFork(resumeAt(video, pending));
            pending = null;
          }
        });
      })
    )
);

const Player = Html.component({
  name: "VideoPreview",
  props: Schema.Struct({
    cardId: Schema.String,
    url: Schema.String,
    mime: Schema.NullOr(Schema.String),
    unsupported: Schema.String,
  }),
  model: Schema.Struct({ media: Media, resume: Schema.NullOr(Resume) }),
  message: Schema.Union([
    Failed,
    Refreshed,
    Schema.TaggedStruct("SourceChanged", {}),
  ]),
}).make({
  init: ($) => ({ media: mediaOf($.props.url), resume: null }),
  onPropsChange: (props, previous) =>
    props.url === previous.url ? undefined : { _tag: "SourceChanged" },
  update: ($, event) => {
    const { media } = $.model;
    switch (event._tag) {
      case "SourceChanged":
        return { media: mediaOf($.props.url), resume: null };
      case "Refreshed":
        return $.evolve({ media: refreshed(media, event) });
      default: {
        const { cardId } = $.props;
        if (!(media.src && refreshable(media, cardId))) {
          return $.model;
        }
        const { playing, time } = event;
        return $.evolve({
          media: { ...media, retried: true },
          resume: time > 0 ? { playing, time } : null,
        }).run(RefreshMedia.make({ cardId, url: media.src }));
      }
    }
  },
  view: (h, { media, resume }) =>
    // A new URL needs a new element: a source change doesn't reload.
    h.video
      .key(media.src ?? "")
      .attrs({ autoplay: "", controls: "", preload: "metadata" })
      .class("h-full w-full rounded-xl bg-black object-contain")
      .onMount(playback({ resume }))
      .children(
        h.source.attrs({
          src: media.src ?? undefined,
          type: h.props.mime ?? undefined,
        }),
        h.track.attr("kind", "captions"),
        h.props.unsupported
      ),
});

const gifPreviewProps = (
  card: ClientCard,
  src: string,
  t: TeakTranslator<"cardPreviews.video">
) => ({
  alt: card.fileName || card.content || t("gifAlt"),
  cardId: card.id,
  class: "h-full w-full rounded-xl object-contain",
  height: 480,
  lazy: false,
  src,
  width: 640,
});

export function VideoPreview({ card }: VideoPreviewProps) {
  const t = useTranslations("cardPreviews.video");
  const url = card.fileUrl;
  if (!url) {
    return null;
  }
  return isGifCard(card) ? (
    <EffectView component={MediaImage} props={gifPreviewProps(card, url, t)} />
  ) : (
    <EffectView
      component={Player}
      props={{
        cardId: card.id,
        url,
        mime: card.mimeType ?? null,
        unsupported: t("unsupported"),
      }}
    />
  );
}
