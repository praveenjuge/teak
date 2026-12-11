import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { Data, Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { useCallback } from "react";
import { isOptimisticCard } from "@/components/cards/types";
import { toast } from "@/components/ui/toast";
import { appCall } from "@/lib/appApi";
import { useAppStore } from "@/lib/appStore";
import {
  type CopyableCard as CardToCopy,
  cardCopyKind,
  cardCopyText,
  resolveImageCopyUrl,
} from "@/lib/cardCopy";
import {
  ClipboardRefused,
  copyText,
  writeClipboardText,
} from "@/lib/clipboard";
import { englishTranslator } from "@/lib/englishTranslators";
import { cardQueries } from "@/lib/queries/cards";
import { fire } from "@/lib/scoped";
import { sizeSvgRoot } from "@/lib/svgSize";

export type ClipboardTranslator = TeakTranslator<"hooks.clipboard">;

const englishClipboard: ClipboardTranslator =
  englishTranslator("hooks.clipboard");

export interface CopyCardContentOptions {
  copyImageToastId?: string;
  t?: ClipboardTranslator;
}

const DEFAULT_IMAGE_TOAST_ID = "copy-image";

/** The picture could not be drawn or turned into a PNG. */
class ImageConversionFailed extends Data.TaggedError("ImageConversionFailed")<{
  readonly cause: unknown;
}> {}

/** The image request answered something that isn't an image to copy. */
class NotAnImage extends Data.TaggedError("NotAnImage")<{
  readonly message: string;
}> {}

/** `blob` drawn on a canvas and read back as a PNG. */
const convertToPng = (
  blob: Blob,
  fallbackWidth = 500,
  fallbackHeight = 500
): Effect.Effect<Blob, ImageConversionFailed> =>
  Effect.callback<Blob, ImageConversionFailed>((resume) => {
    const img = new Image();
    const blobUrl = URL.createObjectURL(blob);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const failed = (cause: unknown) =>
      resume(Effect.fail(new ImageConversionFailed({ cause })));

    img.onload = () => {
      const width = img.naturalWidth || img.width || fallbackWidth;
      const height = img.naturalHeight || img.height || fallbackHeight;
      canvas.width = width;
      canvas.height = height;
      ctx?.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(blobUrl);
      canvas.toBlob((pngBlob) => {
        if (pngBlob) {
          resume(Effect.succeed(pngBlob));
        } else {
          failed(new Error("Failed to create PNG blob"));
        }
      }, "image/png");
    };
    img.onerror = (error) => {
      URL.revokeObjectURL(blobUrl);
      failed(error);
    };
    img.src = blobUrl;
  });

function getSvgDimensions(svgText: string): { width: number; height: number } {
  const viewBoxMatch = svgText.match(/viewBox=["']([^"']+)["']/);
  if (viewBoxMatch) {
    const parts = viewBoxMatch[1].split(/\s+/);
    if (parts.length === 4) {
      return { width: Number(parts[2]), height: Number(parts[3]) };
    }
  }

  const widthMatch = svgText.match(/width=["'](\d+(?:\.\d+)?)["']/);
  const heightMatch = svgText.match(/height=["'](\d+(?:\.\d+)?)["']/);
  if (widthMatch && heightMatch) {
    return { width: Number(widthMatch[1]), height: Number(heightMatch[1]) };
  }

  return { width: 500, height: 500 };
}

/** The image at `url` as a PNG, the one image type every browser copies. */
const fetchImageAsPng = (url: string) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.get(url);
    // An error page is not the image: copy the link instead of the page.
    if (response.status < 200 || response.status >= 300) {
      return yield* new NotAnImage({
        message: `Image request failed with status ${response.status}`,
      });
    }
    const type = (response.headers["content-type"] ?? "").split(";")[0] ?? "";
    const blob = new Blob([yield* response.arrayBuffer], { type });
    if (!blob.type.startsWith("image/")) {
      return yield* new NotAnImage({
        message: `Expected an image, got ${blob.type || "no type"}`,
      });
    }
    if (blob.type === "image/png") {
      return blob;
    }
    if (blob.type === "image/svg+xml") {
      const svgText = yield* Effect.promise(() => blob.text());
      const { width, height } = getSvgDimensions(svgText);
      const sized = new Blob([sizeSvgRoot(svgText, width, height)], {
        type: "image/svg+xml",
      });
      return yield* convertToPng(sized, width, height);
    }
    return yield* convertToPng(blob);
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    // A plain GET to the files host: no `traceparent` to preflight.
    Effect.provideService(HttpClient.TracerPropagationEnabled, false)
  );

/** Text that may still be on its way, such as a link being signed. */
export type CopyContent = string | Effect.Effect<string, unknown>;

const contentOf = (content: CopyContent) =>
  typeof content === "string" ? Effect.succeed(content) : content;

/**
 * Copies a card's text or image. Call it straight from the click or key
 * press, without waiting for anything first: Safari only lets the clipboard
 * be written during that gesture, so the image is handed over as a promise
 * that the clipboard waits for, and `content` may still be on its way.
 */
export const copyCardContentToClipboard = (
  content: CopyContent,
  isImage: boolean,
  options: CopyCardContentOptions = {}
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const imageToastId = options.copyImageToastId ?? DEFAULT_IMAGE_TOAST_ID;
    const t = options.t ?? englishClipboard;

    if (!isImage) {
      const write =
        typeof content === "string" || typeof ClipboardItem === "undefined"
          ? contentOf(content).pipe(Effect.flatMap(writeClipboardText))
          : Effect.tryPromise({
              try: () =>
                navigator.clipboard.write([
                  new ClipboardItem({
                    "text/plain": Effect.runPromise(
                      content.pipe(
                        Effect.map(
                          (text) => new Blob([text], { type: "text/plain" })
                        )
                      )
                    ),
                  }),
                ]),
              catch: (cause) => new ClipboardRefused({ cause }),
            });
      return write.pipe(
        Effect.matchEffect({
          onSuccess: () => Effect.sync(() => toast.success(t("copied"))),
          // A write refused mid-gesture (the page lost focus) often works
          // again.
          onFailure: (error) => {
            console.error("Failed to copy, trying again:", error);
            return copyText(content, {
              copied: t("copied"),
              failed: t("copyFailed"),
            });
          },
        }),
        Effect.asVoid
      );
    }
    toast.loading(t("copyingImage"), { id: imageToastId });
    // The clipboard takes the PNG as a promise it waits for, so the write
    // starts within the gesture.
    const png = Effect.runPromise(
      Effect.flatMap(contentOf(content), fetchImageAsPng)
    );
    return Effect.tryPromise({
      try: () =>
        navigator.clipboard.write([new ClipboardItem({ "image/png": png })]),
      catch: (cause) => new ClipboardRefused({ cause }),
    }).pipe(
      Effect.matchEffect({
        onSuccess: () =>
          Effect.sync(() =>
            toast.success(t("imageCopied"), { id: imageToastId })
          ),
        onFailure: (error) => {
          console.error("Failed to copy the image:", error);
          // An image the browser won't copy is still worth its link.
          return copyText(
            content,
            { copied: t("linkCopied"), failed: t("copyFailed") },
            imageToastId
          );
        },
      }),
      Effect.asVoid
    );
  });

export function useCardClipboard(options: CopyCardContentOptions = {}) {
  const { copyImageToastId } = options;
  const t = useTranslations("hooks.clipboard");

  const handleCopyImage = useCallback(
    (content: CopyContent, isImage: boolean) => {
      fire(
        copyCardContentToClipboard(content, isImage, { copyImageToastId, t })
      );
    },
    [copyImageToastId, t]
  );

  return { handleCopyImage };
}

interface CopyableCard extends CardToCopy {
  contentIsExcerpt?: boolean;
  fileUrl?: string | null;
  id: string;
  thumbnailUrl?: string | null;
}

/** A fresh link to a card's original file. */
const originalFileUrl = (cardId: string) =>
  Effect.map(
    appCall("getCardFileUrl", { params: { cardId } }),
    ({ url }) => url
  );

/**
 * Copies a card from the press that asked: an image card's original
 * picture, or the text or link `cardCopyKind` names. The open card copies an
 * image the same way (`copyImage`).
 */
export function useCopyCard() {
  const store = useAppStore();
  const { handleCopyImage } = useCardClipboard();
  const copyImage = useCallback(
    (card: CopyableCard) => {
      // Started straight from the press: the clipboard write has to begin
      // before any await (see copyCardContentToClipboard).
      handleCopyImage(
        resolveImageCopyUrl({
          cardId: card.id,
          fallbackUrl: card.fileUrl ?? card.thumbnailUrl ?? "",
          fileUrl: originalFileUrl,
          saved: !isOptimisticCard(card.id),
        }),
        true
      );
    },
    [handleCopyImage]
  );
  const copy = useCallback(
    (card: CopyableCard) => {
      if (cardCopyKind(card) === "image") {
        copyImage(card);
        return;
      }
      const text =
        card.contentIsExcerpt && cardCopyKind(card) === "text"
          ? store
              .ensureQueryData(cardQueries.byUrlId({ id: card.id }))
              .pipe(
                Effect.flatMap((detail) =>
                  detail
                    ? Effect.succeed(cardCopyText(detail))
                    : Effect.fail(
                        new ClipboardRefused({ cause: "Card unavailable" })
                      )
                )
              )
          : cardCopyText(card);
      if (text) {
        handleCopyImage(text, false);
      }
    },
    [copyImage, handleCopyImage, store]
  );
  return { copy, copyImage };
}
