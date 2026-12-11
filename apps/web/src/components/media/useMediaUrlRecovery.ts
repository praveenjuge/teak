import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { useScoped } from "@/lib/scoped";
import {
  appendMediaRetryParam,
  canRetryMedia,
  getMediaRenditionFromUrl,
} from "./mediaRecovery";

/**
 * A media URL that asks for a fresh signed URL once when it fails to load:
 * signed URLs expire while a page, or a long video, stays open. `retry`
 * takes the URL that failed and answers true while the fresh one loads,
 * false once there's nothing left to try. A fresh URL replaces `srcSet`,
 * whose other renditions were signed alongside the one that failed.
 *
 * For audio and video, `onError` also notes where playback was, and
 * `resume` picks up there once the new URL's metadata loads.
 */
export function useMediaUrlRecovery({
  cardId,
  src,
  srcSet,
}: {
  cardId?: string;
  src: string | null | undefined;
  srcSet?: string;
}) {
  const refreshMediaUrl = useMutation(
    v1Mutation("refreshCardMediaUrl", {
      invalidates: "none",
      ordered: false,
    })
  ).run;
  const [display, setDisplay] = useState({ src: src ?? undefined, srcSet });
  const retried = useRef<boolean>(false);
  const resumeAt = useRef<{ playing: boolean; time: number } | null>(null);

  useScoped(
    () =>
      Effect.sync(() => {
        setDisplay({ src: src ?? undefined, srcSet });
        retried.current = false;
      }),
    [src, srcSet]
  );

  const retry = useCallback(
    (failedUrl: string): Effect.Effect<boolean> =>
      Effect.suspend(() => {
        if (retried.current || !(cardId && canRetryMedia(failedUrl))) {
          return Effect.succeed(false);
        }
        retried.current = true;
        const rendition = getMediaRenditionFromUrl(failedUrl);
        return refreshMediaUrl({
          params: { cardId },
          body: { url: failedUrl, ...(rendition ? { rendition } : {}) },
        }).pipe(
          Effect.map(({ url }) => {
            if (!url) {
              return false;
            }
            setDisplay({ src: appendMediaRetryParam(url), srcSet: undefined });
            return true;
          }),
          Effect.orElseSucceed(() => false)
        );
      }),
    [cardId, refreshMediaUrl]
  );

  const onError = useCallback(
    (
      element?: HTMLMediaElement | null,
      playing?: boolean
    ): Effect.Effect<boolean> =>
      Effect.suspend(() => {
        resumeAt.current =
          element && element.currentTime > 0
            ? {
                playing: playing ?? !element.paused,
                time: element.currentTime,
              }
            : null;
        return Effect.tap(retry(display.src ?? ""), (retrying) =>
          Effect.sync(() => {
            if (!retrying) {
              resumeAt.current = null;
            }
          })
        );
      }),
    [display.src, retry]
  );

  const resume = useCallback((element: HTMLMediaElement) => {
    const at = resumeAt.current;
    if (!at) {
      return;
    }
    resumeAt.current = null;
    element.currentTime = at.time;
    if (at.playing) {
      element.play().catch(() => undefined);
    }
  }, []);

  return { onError, resume, retry, src: display.src, srcSet: display.srcSet };
}
