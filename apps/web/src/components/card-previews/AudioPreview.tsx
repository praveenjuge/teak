import { useTranslations } from "@teak/i18n/react";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { useRef, useState } from "react";
import { Pause, Play, Sparkles } from "vadivam";
import { useMediaUrlRecovery } from "@/components/media";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { ClientCard } from "@/lib/cardTypes";
import { formatClockTime } from "@/lib/clockTime";
import { fire, listen } from "@/lib/scoped";
import {
  AUDIO_WAVE_BAR_WIDTH_PX,
  AUDIO_WAVE_DETAIL_BARS,
  getWaveformBarHeights,
  isWaveformBars,
} from "../cards/previews/AudioWavePreview";

interface AudioPreviewProps {
  card: ClientCard;
}

// The browser owns playback. Only its timing and playing state belong in the
// model, so the server snapshot never has to serialize a media element.
const AudioNode = Schema.declare<HTMLAudioElement>(
  (value): value is HTMLAudioElement => value instanceof HTMLAudioElement
);
const Action = UiSchema.TaggedEnum({
  Attached: { audio: AudioNode },
  Metadata: { audio: AudioNode },
  Failed: { audio: AudioNode, playing: Schema.Boolean },
  Toggle: {},
  Seek: { position: Schema.Number },
});
const Signal = UiSchema.TaggedEnum({
  Error: { audio: AudioNode },
  Playing: { playing: Schema.Boolean },
  Time: { time: Schema.Number },
  Duration: { duration: Schema.Number },
  Ended: { time: Schema.Number },
});
const Message = Schema.Union([Action, Signal]);
type Message = typeof Message.Type;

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
        send(Action.Attached({ audio }));
        yield* listen(audio, "durationchange", duration);
        yield* listen(audio, "loadedmetadata", () => {
          duration();
          send(Action.Metadata({ audio }));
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
        yield* listen(audio, "error", () => send(Signal.Error({ audio })));
        duration();
      })
    )
);

const Props = Schema.Struct({
  src: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  transcript: Schema.NullOr(Schema.String),
  transcriptLabel: Schema.String,
  duration: Schema.Number,
  heights: Schema.Array(Schema.String),
  real: Schema.Boolean,
  failed: Schema.Boolean,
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
});
type H = Html.H<Message>;
type P = typeof Props.Type;
type State = typeof Model.Type;

function waveform(h: H, p: P, { duration, time }: State) {
  const played =
    duration > 0
      ? Math.round(Math.min(time / duration, 1) * p.heights.length)
      : 0;
  const bars = p.heights.map((height, index) =>
    h.span
      .attr("aria-hidden", "true")
      .class(
        "rounded-full transition-colors motion-reduce:transition-none",
        p.real && "min-w-0 flex-1",
        index < played ? "bg-primary" : "bg-muted-foreground"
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
    .class(
      "absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
    )
    .disabled(p.failed || duration <= 0)
    .value(String(Math.min(time, duration)))
    .on("input", ({ value }) => Action.Seek({ position: Number(value) }));
  return h.div
    .class(
      "has-[input:focus-visible]:ring-ring/50 relative flex h-10 min-w-0 flex-1 items-center justify-between rounded-full has-[input:focus-visible]:ring-[3px]",
      p.real && "gap-px"
    )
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
  if (!p.src) {
    return null;
  }
  const playing = !p.failed && state.playing;
  const button = h.button
    .attrs({
      "data-slot": "button",
      type: "button",
      "aria-label": playing ? p.pause : p.play,
    })
    .class(buttonVariants({ size: "icon", className: "size-11" }))
    .disabled(p.failed)
    .on("click", Action.Toggle())
    .children(
      Icon(h, playing ? Pause : Play, { class: "size-4 fill-current" })
    );
  return h.div
    .class(
      "bg-card flex h-16 items-center gap-3 rounded-full border py-2 pr-5 pl-2.5"
    )
    .children(
      button,
      waveform(h, p, state),
      h.span
        .class("text-muted-foreground shrink-0 text-xs tabular-nums")
        .children(clock(state)),
      h.audio
        .attrs({ hidden: "", preload: "metadata", src: p.src })
        .onMount(playback())
    );
}

const Player = Html.component({
  name: "AudioPreview",
  props: Props,
  model: Model,
  message: Message,
  events: Action,
}).make({
  init: ($) => ({ playing: false, time: 0, duration: $.props.duration }),
  update: ($, event) => {
    switch (event._tag) {
      case "Error":
        return $.evolve({ playing: false }).emit(
          Action.Failed({ audio: event.audio, playing: $.model.playing })
        );
      case "Seek":
        return $.evolve({ time: event.position }).emit(event);
      case "Playing":
        return $.evolve({ playing: event.playing });
      case "Time":
        return $.evolve({ time: event.time });
      case "Duration":
        return $.evolve({ duration: event.duration });
      case "Ended":
        return $.evolve({
          time: 0,
          playing: false,
          duration: $.model.duration || event.time,
        });
      default:
        return $.emit(event);
    }
  },
  view: (h, state) => {
    const p = h.props;
    const caption = p.failed
      ? h.p
          .attr("role", "status")
          .class("text-muted-foreground px-3 text-sm")
          .children(p.failure)
      : p.name &&
        h.p
          .class("text-muted-foreground truncate px-3 text-sm")
          .children(p.name);
    const transcript =
      p.transcript &&
      h.div
        .class("bg-background w-full max-w-xl rounded-xl border")
        .children(
          h.div
            .class("flex w-full items-center gap-2 px-3 pt-3 text-left")
            .children(
              Icon(h, Sparkles, { class: "text-primary h-4 w-4" }),
              h.span.class("font-medium").children(p.transcriptLabel)
            ),
          h.div
            .class("max-h-64 overflow-y-auto p-3")
            .children(
              h.p
                .class("text-sm leading-relaxed whitespace-pre-wrap")
                .children(p.transcript)
            )
        );
    return h.div
      .class("flex min-h-full flex-col items-center justify-center gap-4 p-2")
      .children(
        h.div
          .class("w-full max-w-xl space-y-3")
          .children(controls(h, p, state), caption),
        transcript
      );
  },
});

export function AudioPreview({ card }: AudioPreviewProps) {
  const t = useTranslations("cardPreviews.audio");
  const media = useMediaUrlRecovery({ cardId: card.id, src: card.fileUrl });
  const ref = useRef<HTMLAudioElement | null>(null);
  const [failed, setFailed] = useState(false);
  function handle(event: typeof Action.Type) {
    const audio = ref.current;
    switch (event._tag) {
      case "Attached":
        ref.current = event.audio;
        break;
      case "Metadata":
        media.resume(event.audio);
        break;
      case "Failed":
        fire(
          Effect.tap(media.onError(event.audio, event.playing), (retrying) =>
            Effect.sync(() => setFailed(!retrying))
          )
        );
        break;
      case "Toggle":
        if (audio?.paused) {
          fire(Effect.ignore(Effect.tryPromise(() => audio.play())));
        } else {
          audio?.pause();
        }
        break;
      case "Seek":
        if (audio) {
          audio.currentTime = event.position;
        }
        break;
      default:
        break;
    }
  }
  const detail = card.audioWaveform?.detail;
  return (
    <EffectView
      component={Player}
      onEmit={handle}
      props={{
        src: media.src ?? null,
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
        failed,
        failure: t("loadFailed"),
        real: isWaveformBars(detail, AUDIO_WAVE_DETAIL_BARS),
        heights: getWaveformBarHeights(card.id, detail, AUDIO_WAVE_DETAIL_BARS),
      }}
    />
  );
}
