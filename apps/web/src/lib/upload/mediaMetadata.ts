import { Effect } from "effect";

export interface AdditionalFileMetadata {
  duration?: number;
  height?: number;
  recordingTimestamp?: number;
  width?: number;
}

interface Dimensions {
  height: number;
  width: number;
}

const readDimensions = (file: File) =>
  Effect.suspend(() => {
    const image = file.type?.startsWith("image/");
    const video = file.type?.startsWith("video/");
    if (
      typeof window === "undefined" ||
      typeof document === "undefined" ||
      !(image || video) ||
      (image && typeof Image === "undefined") ||
      (video && typeof document.createElement !== "function")
    ) {
      return Effect.succeed(undefined);
    }
    return Effect.acquireUseRelease(
      Effect.sync(() => URL.createObjectURL(file)),
      (url) =>
        Effect.callback<Dimensions | undefined>((resume) => {
          const finish = (width: number, height: number) =>
            resume(
              Effect.succeed(width && height ? { height, width } : undefined)
            );
          const failed = () => resume(Effect.succeed(undefined));
          if (image) {
            const element = new Image();
            element.onload = () =>
              finish(
                element.naturalWidth || element.width,
                element.naturalHeight || element.height
              );
            element.onerror = failed;
            element.src = url;
            return Effect.sync(() => {
              element.onload = null;
              element.onerror = null;
            });
          }
          const element = document.createElement("video");
          element.preload = "metadata";
          element.muted = true;
          element.playsInline = true;
          element.onloadedmetadata = () =>
            finish(element.videoWidth, element.videoHeight);
          element.onerror = failed;
          element.src = url;
          return Effect.sync(() => {
            element.onloadedmetadata = null;
            element.onerror = null;
          });
        }),
      (url) => Effect.sync(() => URL.revokeObjectURL(url))
    );
  });

export const buildAdditionalFileMetadata = (
  file: File,
  metadata?: AdditionalFileMetadata
): Effect.Effect<AdditionalFileMetadata | undefined> => {
  if (metadata?.width && metadata.height) {
    return Effect.succeed(metadata);
  }
  return Effect.map(readDimensions(file), (dimensions) =>
    dimensions ? { ...dimensions, ...metadata } : metadata
  );
};
