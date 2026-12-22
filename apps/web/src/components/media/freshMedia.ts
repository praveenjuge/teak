import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import { appCall } from "@/lib/appApi";
import {
  appendMediaRetryParam,
  canRetryMedia,
  getMediaRenditionFromUrl,
} from "./mediaRecovery";

/**
 * A media URL inside an Effect UI component's Model. Signed URLs expire while
 * a page, or a long video, stays open, so a URL that fails is refreshed once:
 * `refreshable` says whether to run `RefreshMedia`, and `refreshed` applies
 * its answer. A new `src` prop starts over with `mediaOf`.
 */
export const Media = Schema.Struct({
  /** The URL the props gave. */
  given: Schema.NullOr(Schema.String),
  /** The URL to show: the given one, or the fresh one that replaced it. */
  src: Schema.NullOr(Schema.String),
  retried: Schema.Boolean,
  failed: Schema.Boolean,
});
export type Media = typeof Media.Type;

export const mediaOf = (src: string | null | undefined): Media => ({
  given: src ?? null,
  src: src ?? null,
  retried: false,
  failed: false,
});

export const Refreshed = Schema.TaggedStruct("Refreshed", {
  failedUrl: Schema.String,
  url: Schema.NullOr(Schema.String),
});

export const RefreshMedia = Command.make(
  "RefreshMedia",
  { args: { cardId: Schema.String, url: Schema.String } },
  ({ cardId, url }) => {
    const rendition = getMediaRenditionFromUrl(url);
    return appCall("refreshCardMediaUrl", {
      params: { cardId },
      body: { url, ...(rendition ? { rendition } : {}) },
    }).pipe(
      Effect.map((fresh) =>
        fresh.url ? appendMediaRetryParam(fresh.url) : null
      ),
      Effect.orElseSucceed(() => null),
      Effect.map((fresh) => Refreshed.make({ failedUrl: url, url: fresh }))
    );
  }
);

export const refreshable = (
  { retried, src }: Media,
  cardId: string | null
): cardId is string =>
  !retried && cardId !== null && src !== null && canRetryMedia(src);

/** The answer for a URL that is no longer shown changes nothing. */
export const refreshed = (
  media: Media,
  { failedUrl, url }: typeof Refreshed.Type
): Media => {
  if (media.src !== failedUrl) {
    return media;
  }
  return url
    ? { ...media, src: url, retried: true }
    : { ...media, retried: true, failed: true };
};

/** Where playback was when a URL failed, for the element that replaces it. */
export const Resume = Schema.Struct({
  playing: Schema.Boolean,
  time: Schema.Number,
});

export const resumeAt = (
  element: HTMLMediaElement,
  { playing, time }: typeof Resume.Type
): Effect.Effect<void> =>
  Effect.suspend(() => {
    element.currentTime = time;
    return playing
      ? Effect.ignore(Effect.tryPromise(() => element.play()))
      : Effect.void;
  });
