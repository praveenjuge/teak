import "./previews.css";
import { Effect, FiberSet, Queue, Schema, Stream } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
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
import type { ClientCard } from "@/lib/cardTypes";
import type { Translations } from "@/lib/i18n";
import { listen } from "@/lib/scoped";
import {
  LightboxLabels,
  lightbox,
  lightboxFit,
  lightboxLabels,
  MediaSize,
} from "./lightbox";

const Failed = Schema.TaggedStruct("Failed", {
  playing: Schema.Boolean,
  time: Schema.Number,
});
const Sound = Schema.Struct({ muted: Schema.Boolean, volume: Schema.Number });
const setSound = (
  video: HTMLVideoElement,
  { muted, volume }: typeof Sound.Type
) => {
  video.muted = muted;
  video.volume = volume;
};
// A link that expires mid-playback gets a new element, which carries on from
// the moment the old one stopped, once.
const playback = Mount.makeStream(
  "PreviewPlayback",
  { args: { resume: Schema.NullOr(Resume), sound: Schema.NullOr(Sound) } },
  (video: HTMLVideoElement, { resume, sound }) =>
    Stream.callback<typeof Failed.Type>((queue) =>
      Effect.gen(function* () {
        if (sound) {
          setSound(video, sound);
        }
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
        const run = yield* FiberSet.makeRuntime<never>();
        let pending = resume;
        yield* listen(video, "loadedmetadata", () => {
          if (pending) {
            run(resumeAt(video, pending));
            pending = null;
          }
        });
      })
    )
);

const videoWith = (id: string) => {
  const video = document.getElementById(id);
  return video instanceof HTMLVideoElement ? video : null;
};

const Enlarged = Schema.TaggedStruct("Enlarged", {
  size: MediaSize,
  sound: Schema.NullOr(Sound),
  time: Schema.Number,
});
const UNKNOWN_SIZE = { height: 9, width: 16 };

/** Stops the video in the card, for the large one to carry on from there. */
const Enlarge = Command.make(
  "EnlargeVideo",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.sync(() => {
      const video = videoWith(id);
      video?.pause();
      return Enlarged.make({
        size: video?.videoWidth
          ? { height: video.videoHeight, width: video.videoWidth }
          : UNKNOWN_SIZE,
        sound: video && { muted: video.muted, volume: video.volume },
        time: video?.currentTime ?? 0,
      });
    })
);

/** Hands playback back from the large video to the one in the card. */
const Shrink = Command.make(
  "ShrinkVideo",
  { args: { from: Schema.String, to: Schema.String } },
  ({ from, to }) =>
    Effect.gen(function* () {
      const large = videoWith(from);
      const video = videoWith(to);
      if (large && video) {
        const playing = !(large.paused || large.ended);
        large.pause();
        setSound(video, large);
        yield* resumeAt(video, { playing, time: large.currentTime });
      }
      return Component.noop;
    })
);

export const VideoPreview = Html.component({
  name: "VideoPreview",
  props: Schema.Struct({
    cardId: Schema.String,
    labels: LightboxLabels,
    url: Schema.String,
    name: Schema.String,
    /** A still from the video, shown until it plays. */
    poster: Schema.NullOr(Schema.String),
    unsupported: Schema.String,
  }),
  model: Schema.Struct({
    enlarged: Schema.Boolean,
    media: Media,
    resume: Schema.NullOr(Resume),
    size: MediaSize,
    sound: Schema.NullOr(Sound),
  }),
  message: Schema.Union([
    Enlarged,
    Failed,
    Refreshed,
    Schema.TaggedStruct("Clicked", { id: Schema.String }),
    Schema.TaggedStruct("Closed", {
      from: Schema.String,
      to: Schema.String,
    }),
    Schema.TaggedStruct("SourceChanged", {}),
  ]),
}).make({
  init: ($) => ({
    enlarged: false,
    media: mediaOf($.props.url),
    resume: null,
    size: UNKNOWN_SIZE,
    sound: null,
  }),
  onPropsChange: (props, previous) =>
    props.url === previous.url ? undefined : { _tag: "SourceChanged" },
  update: ($, event) => {
    const { media } = $.model;
    switch (event._tag) {
      case "SourceChanged":
        return $.evolve({ media: mediaOf($.props.url), resume: null });
      case "Refreshed":
        return $.evolve({ media: refreshed(media, event) });
      case "Clicked":
        return $.run(Enlarge.make({ id: event.id }));
      case "Enlarged":
        return $.evolve({
          enlarged: true,
          resume: { playing: true, time: event.time },
          size: event.size,
          sound: event.sound,
        });
      case "Closed":
        return $.evolve({ enlarged: false }).run(
          Shrink.make({ from: event.from, to: event.to })
        );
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
  view: (h, { enlarged, media, resume, size, sound }) => {
    const { labels, name, poster, unsupported } = h.props;
    // A new URL needs a new element: a source change doesn't reload.
    const player = (id: string, at: typeof resume) =>
      h.video
        .key(media.src ?? "")
        .attrs({
          controls: "",
          id: h.id(id),
          // One that carries on from a later moment isn't at its first frame.
          poster: at ? undefined : (poster ?? undefined),
          preload: "metadata",
        })
        .onMount(playback({ resume: at, sound }))
        .children(
          // Without its type: browsers skip "video/quicktime" unread, though
          // they play what is in most .mov files.
          h.source.attr("src", media.src ?? undefined),
          h.track.attr("kind", "captions"),
          unsupported
        );
    const fit = lightboxFit(size);
    return h.div.class("video-preview").children(
      player("video", enlarged ? null : resume)
        .attr("autoplay", enlarged ? undefined : "")
        .class("video-preview-player"),
      // Over the picture but not the player's own controls under it.
      h.button
        .key("enlarge")
        .attrs({
          "aria-haspopup": "dialog",
          "aria-label": labels.open,
          type: "button",
        })
        .class("video-preview-zoom")
        .on("click", { _tag: "Clicked", id: h.id("video") }),
      lightbox(
        h,
        {
          close: { _tag: "Closed", from: h.id("large"), to: h.id("video") },
          labels,
          name,
          open: enlarged,
        },
        [
          player("large", resume)
            .attrs({ autoplay: "", playsinline: "" })
            .class("video-preview-poster", fit.class)
            .style(fit.style),
        ]
      )
    );
  },
});

export const videoPreviewProps = (
  card: ClientCard,
  url: string,
  i18n: Translations
) => ({
  cardId: card.id,
  labels: lightboxLabels(i18n),
  name: card.fileName || i18n.t("cards.types")("video"),
  poster: card.thumbnailUrl ?? null,
  unsupported: i18n.t("cardPreviews.video")("unsupported"),
  url,
});
