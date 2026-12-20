import { gridImageSrcSet } from "@teak/shared/files/images";
import { Effect } from "effect";
import type {
  CSSProperties,
  ImgHTMLAttributes,
  ReactNode,
  SyntheticEvent,
} from "react";
import { useState } from "react";
import { fire } from "@/lib/scoped";
import { useGridTileSizes } from "./gridTileWidth";
import { useMediaUrlRecovery } from "./useMediaUrlRecovery";

interface ResilientMediaImageProps
  extends Omit<ImgHTMLAttributes<HTMLImageElement>, "alt" | "onError" | "src"> {
  alt: string;
  cardId?: string;
  /**
   * Fades the picture in over what's behind it (a tile's colour) once it
   * loads. Only for pictures that load after the page is interactive: one
   * that loads before would stay hidden until then.
   */
  fadeIn?: boolean;
  /** Shown once the image can't load; a blank block by default. */
  fallback?: ReactNode;
  fallbackStyle?: CSSProperties;
  /**
   * A picture in a grid tile: a signed grid image also offers its 256 and
   * 384 px copies (`srcSet`), sized to the grid's columns.
   */
  gridTile?: boolean;
  onPermanentError?: (failedUrl: string) => void;
  src: string;
}

const showLoaded = (image: HTMLImageElement) => {
  image.dataset.loaded = "";
};

// A picture from the cache can finish before React listens for `load`.
const showIfLoaded = (image: HTMLImageElement | null) => {
  if (image?.complete && image.naturalWidth > 0) {
    showLoaded(image);
  }
};

export function ResilientMediaImage({
  alt,
  cardId,
  className,
  fadeIn = false,
  fallback,
  fallbackStyle,
  gridTile = false,
  height = 512,
  onPermanentError,
  sizes,
  src,
  srcSet: givenSrcSet,
  width = 512,
  ...imageProps
}: ResilientMediaImageProps) {
  const tileSizes = useGridTileSizes();
  const tileSrcSet = gridTile ? gridImageSrcSet(src) : undefined;
  const srcSet = givenSrcSet ?? tileSrcSet;
  const media = useMediaUrlRecovery({ cardId, src, srcSet });
  const source = `${src} ${srcSet ?? ""}`;
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const failed = failedSource === source;

  const handleError = (event: SyntheticEvent<HTMLImageElement>) => {
    // Read the element now: React clears currentTarget once this returns.
    const attemptedUrl = event.currentTarget.currentSrc || media.src || "";
    fire(
      Effect.tap(media.retry(attemptedUrl), (retrying) =>
        Effect.sync(() => {
          if (!retrying) {
            setFailedSource(source);
            onPermanentError?.(attemptedUrl);
          }
        })
      )
    );
  };

  if (failed) {
    return (
      fallback ?? (
        <span
          aria-hidden
          className="block h-full w-full"
          style={fallbackStyle}
        />
      )
    );
  }
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: load errors recover the non-interactive media URL
    <img
      {...imageProps}
      alt={alt}
      className={
        fadeIn
          ? `${className ?? ""} opacity-0 transition-opacity duration-200 data-loaded:opacity-100 motion-reduce:transition-none`
          : className
      }
      height={height}
      onError={(event) => void handleError(event)}
      onLoad={fadeIn ? (event) => showLoaded(event.currentTarget) : undefined}
      ref={fadeIn ? showIfLoaded : undefined}
      sizes={media.srcSet && gridTile ? tileSizes : sizes}
      src={media.src}
      srcSet={media.srcSet}
      width={width}
    />
  );
}
