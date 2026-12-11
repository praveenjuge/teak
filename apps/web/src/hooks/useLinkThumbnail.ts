import type { V1Body } from "@teak/api/operations";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { toThumbnailMimeType } from "@teak/shared/thumbnails";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { fire, resource, useScoped } from "@/lib/scoped";
import { putUpload } from "@/lib/upload/pipeline";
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
  const createUploadUrl = useMutation(v1Mutation("createThumbnailUpload")).run;
  // Checking the new image can be slow: it runs at once, not in write order.
  const setLinkThumbnail = useMutation(
    v1Mutation("setCardThumbnail", { ordered: false })
  ).run;
  const resetLinkThumbnail = useMutation(v1Mutation("resetCardThumbnail")).run;
  const undoThumbnailChange = useMutation(v1Mutation("undoCardThumbnail")).run;
  const [active, setActive] = useState<{
    cardId: string;
    previewUrl?: string;
  } | null>(null);
  const busy = useRef<boolean>(false);
  const activePreviewUrl = active?.previewUrl;

  useScoped(
    () =>
      resource(() => {
        if (!activePreviewUrl) {
          return;
        }
        return () => URL.revokeObjectURL(activePreviewUrl);
      }),
    [activePreviewUrl]
  );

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
              onClick: () =>
                fire(
                  undoThumbnailChange({
                    params: { cardId: id },
                    body: { changeId },
                  }).pipe(
                    Effect.match({
                      onFailure: (error) =>
                        toast.error(
                          linkThumbnailErrorMessage(error, errors, tl)
                        ),
                      onSuccess: (result) => {
                        if (result.status === "expired") {
                          toast.error(t("undoExpired"));
                        }
                      },
                    })
                  )
                ),
            }
          : undefined,
      });
    },
    [errors, t, tc, tl, undoThumbnailChange]
  );

  const run = useCallback(
    (id: string, work: Effect.Effect<void, unknown>, preview?: File) => {
      if (busy.current) {
        return;
      }
      busy.current = true;
      setActive({
        cardId: id,
        previewUrl: preview ? URL.createObjectURL(preview) : undefined,
      });
      fire(
        work.pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              toast.error(linkThumbnailErrorMessage(error, errors, tl))
            )
          ),
          Effect.ensuring(
            Effect.sync(() => {
              busy.current = false;
              setActive(null);
            })
          )
        )
      );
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
        Effect.gen(function* () {
          const upload = yield* createUploadUrl({
            params: { cardId: id },
            body: {
              fileSize: file.size,
              mimeType: mimeType as V1Body<"createThumbnailUpload">["mimeType"],
            },
          });
          yield* putUpload(upload.uploadUrl, file, mimeType).pipe(
            Effect.provide(FetchHttpClient.layer)
          );
          const changed = yield* setLinkThumbnail({
            params: { cardId: id },
            body: { fileKey: upload.fileKey },
          });
          captureEvent("card_thumbnail_replaced", { source });
          offerUndo(id, t("replaced"), changed.thumbnailChange);
        }),
        file
      );
    },
    [cardId, createUploadUrl, errors, offerUndo, run, setLinkThumbnail, t]
  );

  const reset = useCallback(() => {
    if (!cardId) {
      return;
    }
    const id = cardId;
    run(
      id,
      Effect.map(
        resetLinkThumbnail({ params: { cardId: id } }),
        ({ thumbnailChange }) => {
          if (thumbnailChange) {
            captureEvent("card_thumbnail_reset");
          }
          offerUndo(id, t("reset"), thumbnailChange);
        }
      )
    );
  }, [cardId, offerUndo, resetLinkThumbnail, run, t]);

  const isActiveCard = Boolean(active && active.cardId === cardId);
  return {
    isBusy: isActiveCard,
    replace,
    reset,
    uploadingPreviewUrl: isActiveCard ? activePreviewUrl : undefined,
  };
}
