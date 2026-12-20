import { useTranslations } from "@teak/i18n/react";
import { Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import { ResilientMediaImage, useMediaUrlRecovery } from "@/components/media";
import { EffectView } from "@/components/ui/EffectView";
import type { ClientCard } from "@/lib/cardTypes";
import { isGifCard } from "@/lib/cardTypes";
import { fire } from "@/lib/scoped";

interface VideoPreviewProps {
  card: ClientCard;
}

// A live element is only needed while handling playback events. Never store
// it in the model or server snapshot.
const VideoNode = Schema.declare<HTMLVideoElement>(
  (value): value is HTMLVideoElement => value instanceof HTMLVideoElement
);
const Failed = Schema.TaggedStruct("Failed", { video: VideoNode });
const Metadata = Schema.TaggedStruct("Metadata", { video: VideoNode });
const Playback = Schema.Union([Failed, Metadata]);
const playback = Mount.makeStream(
  "PreviewPlayback",
  {},
  (video: HTMLVideoElement) =>
    Stream.merge(
      // Error events don't bubble from the source element.
      Stream.fromEventListener(video, "error", { capture: true }).pipe(
        Stream.map(() => Failed.make({ video }))
      ),
      Stream.fromEventListener(video, "loadedmetadata").pipe(
        Stream.map(() => Metadata.make({ video }))
      )
    )
);
const Player = Html.component({
  name: "VideoPreview",
  props: Schema.Struct({
    url: Schema.String,
    mime: Schema.NullOr(Schema.String),
    unsupported: Schema.String,
  }),
  model: Schema.Null,
  message: Playback,
  events: Playback,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) =>
    h.video
      .attrs({ autoplay: "", controls: "", preload: "metadata" })
      .class("h-full w-full rounded-xl bg-black object-contain")
      .onMount(playback())
      .children(
        h.source.attrs({ src: h.props.url, type: h.props.mime ?? undefined }),
        h.track.attr("kind", "captions"),
        h.props.unsupported
      ),
});

export function VideoPreview({ card }: VideoPreviewProps) {
  const t = useTranslations("cardPreviews.video");
  // A dialog left open can outlive its signed URL; this asks for a new one.
  const media = useMediaUrlRecovery({
    cardId: card.id,
    src: card.fileUrl,
  });
  const fileUrl = media.src;

  if (!fileUrl) {
    return null;
  }

  if (isGifCard(card)) {
    return (
      <ResilientMediaImage
        alt={card.fileName || card.content || t("gifAlt")}
        cardId={card.id}
        className="h-full w-full rounded-xl object-contain"
        height={480}
        src={fileUrl}
        width={640}
      />
    );
  }

  // A new URL needs a new element: a source change doesn't reload.
  return (
    <EffectView
      component={Player}
      key={fileUrl}
      onEmit={(event) => {
        if (event._tag === "Failed") {
          fire(media.onError(event.video));
        } else {
          media.resume(event.video);
        }
      }}
      props={{
        url: fileUrl,
        mime: card.mimeType ?? null,
        unsupported: t("unsupported"),
      }}
    />
  );
}
