import "./previews.css";
import type { TeakTranslator } from "@teak/shared/i18n";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as Renderer from "effect/ui/Renderer";
import * as UiSchema from "effect/ui/UiSchema";
import { Pause, Play, Sparkles } from "vadivam";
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
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import type { ClientCard } from "@/lib/cardTypes";
import { formatClockTime } from "@/lib/clockTime";
import { listen } from "@/lib/scoped";
import {
  AUDIO_WAVE_BAR_WIDTH_PX,
  AUDIO_WAVE_DETAIL_BARS,
  getWaveformBarHeights,
  isWaveformBars,
} from "../cards/audioWaveBars";

// The browser owns playback. Only its timing and playing state belong in the
// model, so the server snapshot never has to serialize a media element.
const Signal = UiSchema.TaggedEnum({
  Error: { time: Schema.Number },
  Metadata: {},
  Playing: { playing: Schema.Boolean },
  Time: { time: Schema.Number },
  Duration: { duration: Schema.Number },
  Ended: { time: Schema.Number },
});
const Action = UiSchema.TaggedEnum({
  Toggle: {},
  Seek: { position: Schema.Number },
  SourceChanged: {},
});
const Message = Schema.Union([Action, Signal, Refreshed]);
type Message = typeof Message.Type;

const audioRef = Html.ref("AudioPreviewPlayer", "audio");
const withAudio = (use: (audio: HTMLAudioElement) => Effect.Effect<void>) =>
  Renderer.Refs.use((refs) => refs.lookup(audioRef)).pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: use })),
    Effect.as(Component.noop)
  );
const TogglePlayback = Command.make("TogglePlayback", {}, () =>
  withAudio((audio) =>
    audio.paused
      ? Effect.ignore(Effect.tryPromise(() => audio.play()))
      : Effect.sync(() => audio.pause())
  )
);
const SeekTo = Command.make(
  "SeekTo",
  { args: { time: Schema.Number } },
  ({ time }) =>
    withAudio((audio) =>
      Effect.sync(() => {
        audio.currentTime = time;
      })
    )
);
const ResumePlayback = Command.make("ResumePlayback", { args: Resume }, (at) =>
  withAudio((audio) => resumeAt(audio, at))
);

const playback = Mount.makeStream(
  "AudioPlayback",
  {},
  (audio: HTMLAudioElement) =>
    Stream.callback<Message>((queue) =>
      Effect.gen(function* () {
        const send = (event: Message) => {
          Queue.offerUnsafe(queue, event);
        };
        const duration = () => {
          // WebM recordings may report Infinity until buffered. Keep the upload's duration meanwhile.
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            send(Signal.Duration({ duration: audio.duration }));
          }
        };
        yield* listen(audio, "durationchange", duration);
        yield* listen(audio, "loadedmetadata", () => {
          duration();
          send(Signal.Metadata());
        });
        yield* listen(audio, "play", () =>
          send(Signal.Playing({ playing: true }))
        );
        yield* listen(audio, "pause", () =>
          send(Signal.Playing({ playing: false }))
        );
        yield* listen(audio, "timeupdate", () =>
          send(Signal.Time({ time: audio.currentTime }))
        );
        yield* listen(audio, "ended", () =>
          send(Signal.Ended({ time: audio.currentTime }))
        );
        yield* listen(audio, "error", () =>
          send(Signal.Error({ time: audio.currentTime }))
        );
        duration();
      })
    )
);

const Props = Schema.Struct({
  cardId: Schema.String,
  src: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  transcript: Schema.NullOr(Schema.String),
  transcriptLabel: Schema.String,
  duration: Schema.Number,
  heights: Schema.Array(Schema.String),
  real: Schema.Boolean,
  failure: Schema.String,
  play: Schema.String,
  pause: Schema.String,
  seek: Schema.String,
  seekPosition: Schema.String,
});
const Model = Schema.Struct({
  playing: Schema.Boolean,
  time: Schema.Number,
  duration: Schema.Number,
  media: Media,
  resume: Schema.NullOr(Resume),
});
type H = Html.H<Message>;
type P = typeof Props.Type;
type State = typeof Model.Type;

/**
 * The gaps alone would fill a narrow player, so it draws every other bar, or
 * every fourth. The player's own width decides, which playing doesn't change.
 */
function thinnedOut(index: number) {
  if (index % 2 === 1) {
    return "audio-bar-wide-only";
  }
  return index % 4 === 2 && "audio-bar-medium-only";
}

function waveform(h: H, p: P, { duration, media, time }: State) {
  const played =
    duration > 0
      ? Math.round(Math.min(time / duration, 1) * p.heights.length)
      : 0;
  const bars = p.heights.map((height, index) =>
    h.span
      .attr("data-wave-bar", "")
      .attr("aria-hidden", "true")
      .class(
        "audio-bar",
        p.real && "grows",
        p.real && thinnedOut(index),
        index < played ? "dot-primary" : "audio-bar-unplayed"
      )
      .attr(
        "style",
        p.real
          ? `height:${height}`
          : `height:${height};width:${AUDIO_WAVE_BAR_WIDTH_PX}px`
      )
  );
  const seek = h.input
    .attrs({
      "aria-label": p.seek,
      "aria-valuetext": p.seekPosition
        .replace("{current}", formatClockTime(time))
        .replace("{duration}", formatClockTime(duration)),
      max: String(duration),
      min: "0",
      step: "any",
      type: "range",
    })
    .class("audio-seek")
    .disabled(media.failed || duration <= 0)
    .value(String(Math.min(time, duration)))
    .on("input", ({ value }) => Action.Seek({ position: Number(value) }));
  return h.div
    .class("audio-waveform", p.real && "audio-waveform-bars")
    .children(bars, seek);
}

function clock({ duration, time, playing }: State) {
  const started = time > 0 || playing;
  if (duration <= 0) {
    return started ? formatClockTime(time) : "";
  }
  return started
    ? `${formatClockTime(time)} / ${formatClockTime(duration)}`
    : formatClockTime(duration);
}

function controls(h: H, p: P, state: State) {
  const { failed, src } = state.media;
  if (!src) {
    return null;
  }
  const playing = !failed && state.playing;
  const button = h.button
    .attrs({
      "data-slot": "button",
      type: "button",
      "aria-label": playing ? p.pause : p.play,
    })
    .class(buttonVariants({ size: "icon", className: "audio-play" }))
    .disabled(failed)
    .on("click", Action.Toggle())
    .children(Icon(h, playing ? Pause : Play, { class: "audio-play-icon" }));
  return h.div
    .class("audio-player")
    .children(
      button,
      waveform(h, p, state),
      h.span.class("fine-print tabular no-shrink").children(clock(state)),
      h.audio
        .ref(audioRef)
        .attrs({ hidden: "", preload: "metadata", src })
        .onMount(playback())
    );
}

export const AudioPreview = Html.component({
  name: "AudioPreview",
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: ($) => ({
    playing: false,
    time: 0,
    duration: $.props.duration,
    media: mediaOf($.props.src),
    resume: null,
  }),
  onPropsChange: (props, previous) =>
    props.src === previous.src ? undefined : Action.SourceChanged(),
  update: {
    SourceChanged: ($) =>
      $.evolve({ media: mediaOf($.props.src), resume: null }),
    Refreshed: ($, event) =>
      $.evolve({ media: refreshed($.model.media, event) }),
    Error: ($, { time }) => {
      const { media, playing } = $.model;
      const { cardId } = $.props;
      const stopped = $.evolve({ playing: false });
      return media.src && refreshable(media, cardId)
        ? stopped
            .evolve({
              media: { ...media, retried: true },
              resume: time > 0 ? { playing, time } : null,
            })
            .run(RefreshMedia.make({ cardId, url: media.src }))
        : stopped.evolve({ media: { ...media, failed: true } });
    },
    Metadata: ($) => {
      const { resume } = $.model;
      return resume
        ? $.evolve({ resume: null }).run(ResumePlayback.make(resume))
        : $.model;
    },
    Toggle: ($) => $.run(TogglePlayback.make()),
    Seek: ($, { position }) =>
      $.evolve({ time: position }).run(SeekTo.make({ time: position })),
    Playing: ($, { playing }) => $.evolve({ playing }),
    Time: ($, { time }) => $.evolve({ time }),
    Duration: ($, { duration }) => $.evolve({ duration }),
    Ended: ($, { time }) =>
      $.evolve({
        time: 0,
        playing: false,
        duration: $.model.duration || time,
      }),
  },
  view: (h, state) => {
    const p = h.props;
    const caption = state.media.failed
      ? h.p.attr("role", "status").class("audio-caption").children(p.failure)
      : p.name && h.p.class("audio-caption-line").children(p.name);
    const transcript =
      p.transcript &&
      h.div
        .class("audio-transcript")
        .children(
          h.div
            .class("audio-transcript-toggle")
            .children(
              Icon(h, Sparkles, { class: "audio-transcript-icon" }),
              h.span.class("medium").children(p.transcriptLabel)
            ),
          h.div
            .class("audio-transcript-body")
            .children(h.p.class("audio-transcript-text").children(p.transcript))
        );
    return h.div
      .class("audio-preview")
      .children(
        h.div
          .class("audio-preview-column")
          .children(controls(h, p, state), caption),
        transcript
      );
  },
});

export const audioPreviewProps = (
  card: ClientCard,
  t: TeakTranslator<"cardPreviews.audio">
) => {
  const detail = card.audioWaveform?.detail;
  return {
    cardId: card.id,
    src: card.fileUrl ?? null,
    name: card.fileName ?? null,
    duration: card.fileDuration ?? 0,
    transcript: card.aiTranscript ?? null,
    transcriptLabel: t("transcript"),
    play: t("play"),
    pause: t("pause"),
    seek: t("seek"),
    seekPosition: t("seekPosition", {
      current: "{current}",
      duration: "{duration}",
    }),
    failure: t("loadFailed"),
    real: isWaveformBars(detail, AUDIO_WAVE_DETAIL_BARS),
    heights: getWaveformBarHeights(card.id, detail, AUDIO_WAVE_DETAIL_BARS),
  };
};
