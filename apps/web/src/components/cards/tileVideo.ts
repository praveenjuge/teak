import { Effect, Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import { Play } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { listen } from "@/lib/scoped";
import { CARD_BADGE, MEDIA_SURFACE } from "./cardDisplay";
import { picture, TilePicture } from "./tilePicture";
import type { ScrubMetadata } from "./types";

export function scrubFrameIndex(
  x: number,
  width: number,
  frames: number
): number {
  const count = Math.floor(frames);
  if (!(Number.isFinite(x) && width > 0 && count > 1)) {
    return 0;
  }
  return Math.min(count - 1, Math.max(0, Math.floor((x / width) * count)));
}

/**
 * Places the scrub sprite so the current frame covers the tile the way the
 * still does: a frame of another shape than the tile (a 9:16 recording in a
 * 3:4 tile) is cropped around its center, never stretched.
 */
export function scrubSpriteStyle(
  frame: number,
  scrub: Pick<ScrubMetadata, "frameHeight" | "frames" | "frameWidth">,
  tileRatio: number
): { height: string; left: string; top: string; width: string } {
  const frameRatio =
    scrub.frameWidth > 0 && scrub.frameHeight > 0
      ? scrub.frameWidth / scrub.frameHeight
      : tileRatio;
  const frameWidth = Math.max(frameRatio / tileRatio, 1) * 100;
  const frameHeight = Math.max(tileRatio / frameRatio, 1) * 100;
  const round = (value: number) => `${Number(value.toFixed(4))}%`;
  return {
    height: round(frameHeight),
    left: round(-(frame * frameWidth + (frameWidth - 100) / 2)),
    top: round(-(frameHeight - 100) / 2),
    width: round(scrub.frames * frameWidth),
  };
}

/** How long a video that's done playing stays loaded, over its still. */
export const HOVER_VIDEO_RELEASE_MS = 2000;

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * Where the mouse is over the tile, from 0 at its left edge to 1, or null
 * once it leaves. A finger has no resting place, so it never counts.
 */
const followMouse = Mount.makeStream(
  "FollowMouse",
  {},
  (tile: HTMLDivElement) =>
    Stream.callback<number | null>((positions) => {
      const follow = (event: PointerEvent) => {
        if (event.pointerType !== "mouse") {
          return;
        }
        const { left, width } = tile.getBoundingClientRect();
        Queue.offerUnsafe(
          positions,
          event.type === "pointerleave"
            ? null
            : (event.clientX - left) / Math.max(width, 1)
        );
      };
      return Effect.forEach(
        ["pointerenter", "pointermove", "pointerleave"],
        (type) => listen(tile, type, follow),
        { discard: true }
      );
    })
);

/** `over` while the mouse rests on the tile, `released` a while after. */
const watchHover = Mount.makeStream("WatchHover", {}, (tile: HTMLDivElement) =>
  Stream.merge(
    Stream.fromEventListener(tile, "mouseenter").pipe(
      Stream.filter(() => !prefersReducedMotion()),
      Stream.map(() => true)
    ),
    Stream.fromEventListener(tile, "mouseleave").pipe(Stream.map(() => false))
  ).pipe(
    Stream.switchMap((over) =>
      over
        ? Stream.succeed("over" as const)
        : Stream.concat(
            Stream.succeed("out" as const),
            Stream.fromEffect(
              Effect.as(
                Effect.sleep(HOVER_VIDEO_RELEASE_MS),
                "released" as const
              )
            )
          )
    )
  )
);

/** Plays the video while `playing`, and rests it on an early frame after. */
const playWhile = Mount.make(
  "PlayWhile",
  { args: { playing: Schema.Boolean } },
  (video: HTMLVideoElement, _, changes) => {
    const follow = (next: boolean) =>
      next
        ? Effect.tryPromise(() => video.play()).pipe(
            Effect.ignore,
            Effect.forkDetach
          )
        : Effect.sync(() => {
            video.pause();
            video.currentTime = 0.1;
          });
    return Effect.gen(function* () {
      // The attribute only sets the default for a video made by script.
      video.muted = true;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          // A removed video can keep its buffer and decoder until it's
          // collected; dropping its source frees them now, and stops a
          // download that's still running.
          video.removeAttribute("src");
          video.load();
        })
      );
      // Starts with this render's args.
      yield* Stream.runForEach(changes, (next) => follow(next.playing));
      return yield* Effect.never;
    });
  }
);

export const playBadge = <M>(h: Html.H<M>, duration: string | null) =>
  h.div
    .class(CARD_BADGE)
    .children(Icon(h, Play, { class: "tile-play-icon" }), duration);

/** Room for a picture, over the local copy it takes the place of. */
export const surface = <M>(
  h: Html.H<M>,
  ratio: number,
  under: string | null = null,
  color: string | null = null
) =>
  h.div.class(MEDIA_SURFACE, under && "tile-surface").style({
    aspectRatio: String(ratio),
    backgroundColor: color,
    backgroundImage: under && `url("${under}")`,
  });

const video = {
  duration: Schema.NullOr(Schema.String),
  ratio: Schema.Number,
  still: Schema.NullOr(TilePicture),
  /** A local copy of the still, shown until that has loaded. */
  under: Schema.NullOr(Schema.String),
};
/** A strip of a video's frames, side by side. */
export const Strip = Schema.Struct({
  frameHeight: Schema.Number,
  frames: Schema.Number,
  frameWidth: Schema.Number,
  url: Schema.String,
});
const Failed = Schema.TaggedStruct("Failed", { url: Schema.String });
const failed = (url: string) => Failed.make({ url });

const Moved = Schema.TaggedStruct("Moved", {
  position: Schema.NullOr(Schema.Number),
});
const SpriteLoaded = Schema.TaggedStruct("SpriteLoaded", {});

/** A video with a strip of its frames: the mouse scrubs through them. */
export const ScrubTile = Html.component({
  name: "ScrubTile",
  props: Schema.Struct({ ...video, scrub: Strip }),
  model: Schema.Struct({
    /** The strip loads on the first hover, and stays. */
    hovered: Schema.Boolean,
    loaded: Schema.Boolean,
    position: Schema.NullOr(Schema.Number),
  }),
  message: Schema.Union([Failed, Moved, SpriteLoaded]),
  events: Failed,
}).make({
  init: () => ({ hovered: false, loaded: false, position: null }),
  update: {
    Failed: ($, event) => $.emit(event),
    Moved: ($, { position }) => $.evolve({ hovered: true, position }),
    SpriteLoaded: ($) => $.evolve({ loaded: true }),
  },
  view: (h, { hovered, loaded, position }) => {
    const { duration, ratio, scrub, still, under } = h.props;
    return surface(h, ratio, under)
      .onMount(
        followMouse().pipe(Mount.map((next) => Moved.make({ position: next })))
      )
      .children(
        still && picture(h, still, failed),
        hovered &&
          h.img
            .key("strip")
            .attrs({
              alt: "",
              decoding: "async",
              draggable: "false",
              src: scrub.url,
            })
            .class(
              "tile-scrub",
              !(loaded && position !== null) && "see-through"
            )
            .style(
              scrubSpriteStyle(
                scrubFrameIndex(position ?? 0, 1, scrub.frames),
                scrub,
                ratio
              )
            )
            .on("load", SpriteLoaded.make({}))
            .on("error", failed(scrub.url)),
        position !== null && playBadge(h, duration)
      );
  },
});

const Hovered = Schema.TaggedStruct("Hovered", {
  state: Schema.Literals(["over", "out", "released"]),
});

/** A video without one: it plays while the mouse rests on it. */
export const HoverVideoTile = Html.component({
  name: "HoverVideoTile",
  props: Schema.Struct({ ...video, url: Schema.String }),
  model: Schema.Struct({ loaded: Schema.Boolean, over: Schema.Boolean }),
  message: Schema.Union([Failed, Hovered]),
  events: Failed,
}).make({
  init: () => ({ loaded: false, over: false }),
  update: {
    Failed: ($, event) => $.emit(event),
    Hovered: ($, { state }) => ({
      // With a still to fall back on, a video that's done playing leaves
      // the page, so sweeping over a grid doesn't leave one per card.
      // Without one, its first frame is the card's picture, so it stays.
      loaded:
        state === "over" ||
        ($.model.loaded && !(state === "released" && $.props.still)),
      over: state === "over",
    }),
  },
  view: (h, { loaded, over }) => {
    const { duration, ratio, still, under, url } = h.props;
    return surface(h, ratio, under)
      .onMount(watchHover().pipe(Mount.map((state) => Hovered.make({ state }))))
      .children(
        still &&
          h.div.class(over && "unseen").children(picture(h, still, failed)),
        loaded &&
          h.video
            .attrs({
              loop: "",
              muted: "",
              playsinline: "",
              preload: "metadata",
              src: url,
            })
            .class(
              "tile-hover-video",
              still && "fill-parent",
              still && !over && "unseen"
            )
            .onMount(playWhile({ playing: over }))
            .children(h.track.attr("kind", "captions")),
        over && playBadge(h, duration)
      );
  },
});
