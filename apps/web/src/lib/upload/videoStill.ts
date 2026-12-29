import { Data, Effect } from "effect";

/** This browser can't draw the video, such as HEVC in some of them. */
class NoVideoStill extends Data.TaggedError("NoVideoStill") {}

/** Many videos open on black, so the still is from a moment later. */
const STILL_AT_SECONDS = 0.1;
/** As wide as the grid's largest tile picture. */
const STILL_WIDTH = 512;

const happens = (video: HTMLVideoElement, event: string) =>
  Effect.callback<void, NoVideoStill>((resume) => {
    const controller = new AbortController();
    const { signal } = controller;
    video.addEventListener(event, () => resume(Effect.void), { signal });
    video.addEventListener("error", () => resume(new NoVideoStill()), {
      signal,
    });
    return Effect.sync(() => controller.abort());
  });

/** An early picture of a video still on this device, and the video's size. */
export const videoStill = (file: File) =>
  Effect.scoped(
    Effect.gen(function* () {
      const url = yield* Effect.acquireRelease(
        Effect.sync(() => URL.createObjectURL(file)),
        (made) => Effect.sync(() => URL.revokeObjectURL(made))
      );
      const video = yield* Effect.acquireRelease(
        Effect.sync(() => document.createElement("video")),
        (made) =>
          Effect.sync(() => {
            made.removeAttribute("src");
            made.load();
          })
      );
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.src = url;
      yield* happens(video, "loadeddata");
      const { videoHeight, videoWidth } = video;
      if (!(videoHeight && videoWidth)) {
        return yield* new NoVideoStill();
      }
      video.currentTime = STILL_AT_SECONDS;
      yield* happens(video, "seeked");
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, STILL_WIDTH / videoWidth);
      canvas.width = Math.round(videoWidth * scale);
      canvas.height = Math.round(videoHeight * scale);
      canvas
        .getContext("2d")
        ?.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = yield* Effect.callback<Blob, NoVideoStill>((resume) => {
        canvas.toBlob(
          (made) => resume(made ? Effect.succeed(made) : new NoVideoStill()),
          "image/jpeg",
          0.8
        );
      });
      return { blob, fileHeight: videoHeight, fileWidth: videoWidth };
    })
  ).pipe(Effect.timeout("10 seconds"));
