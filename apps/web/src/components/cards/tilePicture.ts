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

/**
 * Reports the URL that failed, which `srcset` picks, and marks a loaded
 * picture `data-loaded` so it fades in. The mark goes straight on the
 * element: a grid of loading pictures shouldn't draw every tile again. One
 * that failed is marked `data-broken`, which hides the browser's broken
 * picture until a fresh URL loads.
 */
const watchPicture = Mount.makeStream(
  "WatchPicture",
  {},
  (image: HTMLImageElement) =>
    Stream.callback<string>((failures) =>
      Effect.gen(function* () {
        const loaded = () => {
          image.dataset.loaded = "";
          delete image.dataset.broken;
        };
        yield* listen(image, "load", loaded);
        yield* listen(image, "error", () => {
          delete image.dataset.loaded;
          image.dataset.broken = "";
          Queue.offerUnsafe(failures, image.currentSrc || image.src);
        });
        // One from the cache, or the server's, can finish before this.
        if (image.complete && image.naturalWidth > 0) {
          loaded();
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
    ? h.span.attr("aria-hidden", "true").class("block h-full w-full")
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
        .class(
          "h-full w-full object-cover data-broken:opacity-0",
          fit,
          fade &&
            "opacity-0 transition-opacity duration-200 data-loaded:opacity-100 motion-reduce:transition-none"
        )
        .onMount(watchPicture().pipe(Mount.map(onFailed)));
