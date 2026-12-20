import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS } from "@/constants/toast";
import { useCreateNote } from "@/hooks/useCardMutations";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useUpgradeAction } from "@/hooks/useUpgradeAction";
import { markdownTools } from "@/lib/markdownLater";
import { fire } from "@/lib/scoped";

export interface SaveNoteOptions {
  onOpenCard?: (cardId: string) => void;
  onSuccess?: () => void;
}

export interface SaveNoteCallbacks {
  onNotSaved?: () => void;
  onRestored?: () => void;
  via?: "text_form" | "empty_search";
}

export function useSaveNote({ onOpenCard, onSuccess }: SaveNoteOptions = {}) {
  const t = useTranslations("forms.addCard");
  const tEditor = useTranslations("textEditor");
  const tc = useTranslations("common");
  const errors = useServerErrors();
  const { showCreateFailure } = useUpgradeAction();
  const createCard = useCreateNote();

  const failed = useCallback(
    (error: unknown, toastId: string, fallback: string) => {
      if (!showCreateFailure(error, { id: toastId })) {
        // A plain Error here is the transport's own text ("The request
        // failed (500)"), which isn't for people; server reasons still come
        // through.
        toast.error(errors.message(error, fallback), { id: toastId });
      }
    },
    [errors, showCreateFailure]
  );

  const openAction = useCallback(
    (cardId: string) =>
      onOpenCard
        ? { action: { label: t("open"), onClick: () => onOpenCard(cardId) } }
        : {},
    [onOpenCard, t]
  );

  const restoreFromTrash = useCallback(
    (text: string, toastId: string, onRestored?: () => void) =>
      Effect.gen(function* () {
        toast.loading(t("restoring"), { id: toastId });
        const { noteCaptureSavedMessage, prepareNoteCapture } =
          yield* markdownTools;
        const capture = prepareNoteCapture(text);
        return yield* createCard({
          ...capture,
          trashedDuplicate: "restore",
        }).pipe(
          Effect.match({
            onFailure: (error) => {
              console.error("Failed to restore card:", error);
              failed(error, toastId, t("restoreFailed"));
            },
            onSuccess: (saved) => {
              onRestored?.();
              onSuccess?.();
              let message = noteCaptureSavedMessage(capture, tEditor);
              if (saved.wasTrashed) {
                message = t("restoredFromTrash");
              } else if (saved.outcome === "resaved") {
                message = t("resaved");
              }
              toast.success(message, {
                id: toastId,
                ...openAction(saved.cardId),
              });
            },
          })
        );
      }),
    [createCard, failed, onSuccess, openAction, t, tEditor]
  );

  const saveNote = useCallback(
    (
      text: string,
      { onNotSaved, onRestored, via = "text_form" }: SaveNoteCallbacks = {}
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const toastId = toast.loading(
          navigator.onLine ? tc("saving") : t("savingOffline")
        );
        captureEvent("card_create_submitted", {
          card_type: "text",
          source: "web",
          via,
        });
        const { noteCaptureSavedMessage, prepareNoteCapture } =
          yield* markdownTools;
        const capture = prepareNoteCapture(text);
        return yield* createCard({
          ...capture,
          trashedDuplicate: "report",
        }).pipe(
          Effect.match({
            onFailure: (error) => {
              console.error("Failed to create card:", error);
              onNotSaved?.();
              failed(error, toastId, t("saveFailed"));
              return false;
            },
            onSuccess: (saved) => {
              if (saved.outcome === "inTrash") {
                // Nothing was saved: the toast offers the card in Trash
                // instead of a second copy.
                onNotSaved?.();
                toast.info(t("inTrash"), {
                  ...MANUAL_CLOSE_TOAST_OPTIONS,
                  action: {
                    label: t("restore"),
                    onClick: () =>
                      fire(restoreFromTrash(text, toastId, onRestored)),
                  },
                  id: toastId,
                });
                return false;
              }
              onSuccess?.();
              if (saved.outcome === "resaved") {
                toast.success(
                  saved.wasArchived ? t("resavedFromArchive") : t("resaved"),
                  { id: toastId, ...openAction(saved.cardId) }
                );
              } else {
                toast.success(noteCaptureSavedMessage(capture, tEditor), {
                  id: toastId,
                });
              }
              return true;
            },
          })
        );
      }),
    [
      createCard,
      failed,
      onSuccess,
      openAction,
      restoreFromTrash,
      t,
      tc,
      tEditor,
    ]
  );

  return { saveNote };
}

/**
 * "Save as a note" for a search that found nothing: `save` is undefined
 * when there are no words to save. One save at a time, since offline or on
 * a slow connection the empty state stays until the server answers and each
 * click would save another copy.
 */
export function useSaveSearchAsNote({
  noteText,
  ...options
}: SaveNoteOptions & { noteText: string | null }) {
  const { saveNote } = useSaveNote(options);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef<boolean>(false);
  const save = noteText
    ? () => {
        if (inFlight.current) {
          return;
        }
        inFlight.current = true;
        setSaving(true);
        fire(
          saveNote(noteText, { via: "empty_search" }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                inFlight.current = false;
                setSaving(false);
              })
            )
          )
        );
      }
    : undefined;
  return { save, saving };
}
