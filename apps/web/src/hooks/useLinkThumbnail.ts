import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import type { V1Body } from "@teak/shared/publicApiOperations";
import { toThumbnailMimeType } from "@teak/shared/thumbnails";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import {
  uploadAttemptTimeoutMs,
  uploadWithTransientRetry,
} from "@/lib/upload/transport";
import {
  linkThumbnailErrorMessage,
  linkThumbnailFileProblem,
} from "../lib/linkThumbnail";

export type LinkThumbnailSource = "drop" | "paste" | "pick";

export interface LinkThumbnailControl {
  isBusy: boolean;
  replace: (file: File, source: LinkThumbnailSource) => void;
  reset: () => void;
  uploadingPreviewUrl?: string;
}

export function useLinkThumbnail(
  cardId: string | null | undefined
): LinkThumbnailControl {
  const t = useTranslations("hooks.linkThumbnail");
  const tl = useTranslations("lib.linkThumbnail");
  const tc = useTranslations("common");
  const errors = useTranslations("errors");
  const createUploadUrl = useMutation(
    v1Mutation("createThumbnailUpload")
  ).mutateAsync;
  // Checking the new image can be slow: it runs at once, not in write order.
  const setLinkThumbnail = useMutation(
    v1Mutation("setCardThumbnail", { ordered: false })
  ).mutateAsync;
  const resetLinkThumbnail = useMutation(
    v1Mutation("resetCardThumbnail")
  ).mutateAsync;
  const undoThumbnailChange = useMutation(
    v1Mutation("undoCardThumbnail")
  ).mutateAsync;
  const [active, setActive] = useState<{
    cardId: string;
    previewUrl?: string;
  } | null>(null);
  const busy = useRef<boolean>(false);
  const activePreviewUrl = active?.previewUrl;

  useEffect(() => {
    if (!activePreviewUrl) {
      return;
    }
    return () => URL.revokeObjectURL(activePreviewUrl);
  }, [activePreviewUrl]);

  const offerUndo = useCallback(
    (
      id: string,
      message: string,
      change: { changeId: string; undoUntil: number } | null
    ) => {
      const changeId = change?.changeId;
      const undoUntil = change?.undoUntil;
      toast.success(message, {
        duration: undoUntil ? Math.max(undoUntil - Date.now(), 4000) : 4000,
        action: changeId
          ? {
              label: tc("undo"),
              onClick: () => {
                undoThumbnailChange({
                  params: { cardId: id },
                  body: { changeId },
                })
                  .then((result) => {
                    if (result.status === "expired") {
                      toast.error(t("undoExpired"));
                    }
                  })
                  .catch((error: unknown) =>
                    toast.error(linkThumbnailErrorMessage(error, errors, tl))
                  );
              },
            }
          : undefined,
      });
    },
    [errors, t, tc, tl, undoThumbnailChange]
  );

  const run = useCallback(
    async (id: string, work: () => Promise<void>, preview?: File) => {
      if (busy.current) {
        return;
      }
      busy.current = true;
      setActive({
        cardId: id,
        previewUrl: preview ? URL.createObjectURL(preview) : undefined,
      });
      try {
        await work();
      } catch (error) {
        toast.error(linkThumbnailErrorMessage(error, errors, tl));
      } finally {
        busy.current = false;
        setActive(null);
      }
    },
    [errors, tl]
  );

  const replace = useCallback(
    (file: File, source: LinkThumbnailSource) => {
      if (!cardId) {
        return;
      }
      const problem = linkThumbnailFileProblem(file, errors);
      if (problem) {
        toast.error(problem);
        return;
      }
      const id = cardId;
      const mimeType = toThumbnailMimeType(file.type) ?? file.type;
      run(
        id,
        async () => {
          const upload = await createUploadUrl({
            params: { cardId: id },
            body: {
              fileSize: file.size,
              mimeType: mimeType as V1Body<"createThumbnailUpload">["mimeType"],
            },
          });
          const response = await uploadWithTransientRetry(
            (signal) =>
              fetch(upload.uploadUrl, {
                body: file,
                headers: { "Content-Type": mimeType },
                method: "PUT",
                signal,
              }),
            new AbortController().signal,
            { timeoutMs: uploadAttemptTimeoutMs(file.size) }
          );
          if (!response.ok) {
            throw new Error(`Upload failed with status ${response.status}`);
          }
          const changed = await setLinkThumbnail({
            params: { cardId: id },
            body: { fileKey: upload.fileKey },
          });
          captureEvent("card_thumbnail_replaced", { source });
          offerUndo(id, t("replaced"), changed.thumbnailChange);
        },
        file
      ).catch(() => undefined);
    },
    [cardId, createUploadUrl, errors, offerUndo, run, setLinkThumbnail, t]
  );

  const reset = useCallback(() => {
    if (!cardId) {
      return;
    }
    const id = cardId;
    run(id, async () => {
      const { thumbnailChange } = await resetLinkThumbnail({
        params: { cardId: id },
      });
      if (thumbnailChange) {
        captureEvent("card_thumbnail_reset");
      }
      offerUndo(id, t("reset"), thumbnailChange);
    }).catch(() => undefined);
  }, [cardId, offerUndo, resetLinkThumbnail, run, t]);

  const isActiveCard = Boolean(active && active.cardId === cardId);
  return {
    isBusy: isActiveCard,
    replace,
    reset,
    uploadingPreviewUrl: isActiveCard ? activePreviewUrl : undefined,
  };
}
