import { Effect, Queue, Schema, Stream } from "effect";
import type * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import { listen } from "@/lib/scoped";

/** A picture in a tile, with a fresh URL in `src` after a failed load. */
export const TilePicture = Schema.Struct({
  alt: Schema.String,
  height: Schema.Number,
  /** Near the top of the page: loads at once, ahead of the others. */
  priority: Schema.Boolean,
  sizes: Schema.NullOr(Schema.String),
  /** Null once there's nothing left to try. */
  src: Schema.NullOr(Schema.String),
  srcSet: Schema.NullOr(Schema.String),
  width: Schema.Number,
});
export type TilePicture = typeof TilePicture.Type;

/** A picture there sooner than this, as from the cache, just shows. */
const SLOW_MS = 100;

/**
 * Reports the URL that failed, which `srcset` picks, and marks a picture that
 * takes a while `data-waiting`, so it fades in. Nothing else hides one: the
 * page can show the server's pictures long before the app runs. The marks go
 * straight on the element: a grid of loading pictures shouldn't draw every tile
 * again. `data-broken` hides the browser's broken picture until a fresh URL
 * loads.
 */
const watchPicture = Mount.makeStream(
  "WatchPicture",
  {},
  (image: HTMLImageElement) =>
    Stream.callback<string>((failures) =>
      Effect.gen(function* () {
        const loaded = () => {
          delete image.dataset.waiting;
          delete image.dataset.broken;
        };
        yield* listen(image, "load", loaded);
        yield* listen(image, "error", () => {
          delete image.dataset.waiting;
          image.dataset.broken = "";
          Queue.offerUnsafe(failures, image.currentSrc || image.src);
        });
        yield* Effect.sleep(SLOW_MS);
        // One that already shows its first lines goes on without a fade.
        if (!image.complete && image.naturalWidth === 0) {
          image.dataset.waiting = "";
        }
      })
    )
);

export const picture = <M>(
  h: Html.H<M>,
  { alt, height, priority, sizes, src, srcSet, width }: TilePicture,
  onFailed: (url: string) => M,
  { fade = !priority, fit }: { fade?: boolean; fit?: string } = {}
) =>
  src === null
    ? h.span.attr("aria-hidden", "true").class("fill-box")
    : h.img
        .attrs({
          alt,
          decoding: "async",
          fetchpriority: priority ? "high" : undefined,
          height: String(height),
          loading: priority ? "eager" : "lazy",
          sizes: srcSet ? (sizes ?? undefined) : undefined,
          srcset: srcSet ?? undefined,
          src,
          width: String(width),
        })
        .class("picture", fit, fade && "picture-fading")
        .onMount(watchPicture().pipe(Mount.map(onFailed)));
