import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS } from "@/constants/toast";
import { useCreateNote } from "@/hooks/useCardMutations";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useUpgradeAction } from "@/hooks/useUpgradeAction";
import { fire } from "@/lib/scoped";
import {
  noteCaptureSavedMessage,
  prepareNoteCapture,
} from "../text-editor/noteCapture";

export interface SaveNoteOptions {
  onOpenCard?: (cardId: string) => void;
  onSuccess?: () => void;
}

export interface SaveNoteCallbacks {
  /** Nothing was saved (an error, or the same note is in Trash). */
  onNotSaved?: () => void;
  /** The note in Trash came back after "Restore". */
  onRestored?: () => void;
  /** Where the save came from, for analytics. */
  via?: "text_form" | "empty_search";
}

/**
 * Saves text as a note the way the composer does: shown at once (offline
 * too), with a toast for each outcome — saved, already in Teak, in Trash
 * (with Restore), over the card limit (with Upgrade) or failed.
 */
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
      Effect.suspend(() => {
        toast.loading(t("restoring"), { id: toastId });
        const capture = prepareNoteCapture(text);
        return createCard({ ...capture, trashedDuplicate: "restore" }).pipe(
          Effect.match({
            onFailure: (error) => {
              console.error("Failed to restore card:", error);
              failed(error, toastId, t("restoreFailed"));
            },
            onSuccess: (saved) => {
              onRestored?.();
              onSuccess?.();
              // The card may have left Trash (or been deleted) since the
              // first save.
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

  /** Saves `text`; true once it is saved. A failure shows in its toast. */
  const saveNote = useCallback(
    (
      text: string,
      { onNotSaved, onRestored, via = "text_form" }: SaveNoteCallbacks = {}
    ): Effect.Effect<boolean> =>
      Effect.suspend(() => {
        // Offline, the note still shows at once and saves on reconnecting.
        const toastId = toast.loading(
          navigator.onLine ? tc("saving") : t("savingOffline")
        );
        captureEvent("card_create_submitted", {
          card_type: "text",
          source: "web",
          via,
        });
        const capture = prepareNoteCapture(text);
        return createCard({ ...capture, trashedDuplicate: "report" }).pipe(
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
