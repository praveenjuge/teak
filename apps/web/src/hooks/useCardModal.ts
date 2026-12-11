import { useTranslations } from "@teak/i18n/react";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect } from "effect";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { appCall } from "@/lib/appApi";
import { type ClientCard, isFileCardType } from "@/lib/cardTypes";
import { openCardLink } from "@/lib/openCardLink";
import { fire, resource, useScoped } from "@/lib/scoped";
import { useRecordCardOpened, useUpdateCardField } from "./useCardMutations";
import { useWarnBeforeUnload } from "./useWarnBeforeUnload";

export type TextField =
  | "content"
  | "url"
  | "notes"
  | "aiSummary"
  | "metadataTitle";

type PendingChanges = Partial<Record<TextField, string>>;

export type CardSaveState = "idle" | "unsaved" | "saving" | "saved" | "error";

export interface CardModalOptions {
  card?: ClientCard | null;
  onOpenLink?: (url: string) => void;
}

/**
 * A note or quote with nothing in it isn't saved, as the composer won't
 * create one: the card keeps the content it last saved.
 */
const isBlankRequiredField = (field: TextField, value: string) =>
  (field === "metadataTitle" || field === "content") && !value.trim();

export function getUnsavedUpdates(
  card: Partial<Record<TextField, string | null | undefined>>,
  pending: PendingChanges,
  saved: PendingChanges
): { field: TextField; value: string }[] {
  return (Object.keys(pending) as TextField[])
    .map((field) => ({ field, value: pending[field] }))
    .filter(
      (update): update is { field: TextField; value: string } =>
        update.value !== undefined &&
        !isBlankRequiredField(update.field, update.value) &&
        update.value !== (card[update.field] ?? "") &&
        update.value !== saved[update.field]
    );
}

/** How long "Saved" shows after edits are written. */
const SAVED_CONFIRMATION_MS = 2000;

export function useCardModal(
  cardId: string | null,
  options: CardModalOptions = {}
) {
  const { card = null, onOpenLink } = options;
  const t = useTranslations("hooks.cardActions");
  const [pendingChanges, setPendingChanges] = useState<PendingChanges>({});
  const [savedValues, setSavedValues] = useState<PendingChanges>({});
  const [isSaved, setIsSaved] = useState(false);
  // One timer hides "Saved", and each save restarts it, so an earlier save's
  // timer (on this card or the last one) never cuts the new "Saved" short.
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopSavedTimer = useCallback(() => {
    if (savedTimerRef.current !== null) {
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, []);
  useScoped(() => resource(() => stopSavedTimer), [stopSavedTimer]);
  // Saves still in flight, for this card or one left meanwhile.
  const [savesInFlight, setSavesInFlight] = useState(0);
  const isSaving = savesInFlight > 0;
  const [saveFailed, setSaveFailed] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [editsCardId, setEditsCardId] = useState(cardId);

  const recordOpened = useRecordCardOpened();
  // Each card opened counts once, for Recently opened; a failure is quiet.
  useScoped(
    () =>
      Effect.sync(() => {
        if (cardId) {
          recordOpened({ params: { cardId } });
        }
      }),
    [cardId, recordOpened]
  );

  if (editsCardId !== cardId) {
    setEditsCardId(cardId);
    setPendingChanges({});
    setSavedValues({});
    setIsSaved(false);
    setSaveFailed(false);
  }

  const notifySaveFailed = useCallback(
    (error: unknown) => {
      captureClientException(error, { operation: "card.update" });
      toast.error(t("failed.saveChanges"));
    },
    [t]
  );

  const updateCardField = useUpdateCardField();

  const unsavedUpdates = useMemo(
    () => (card ? getUnsavedUpdates(card, pendingChanges, savedValues) : []),
    [card, pendingChanges, savedValues]
  );

  const hasUnsavedChanges = unsavedUpdates.length > 0;

  // The card open after the latest commit, so a save or delete that
  // finishes after the user moved on doesn't touch the card open now.
  const openCardIdRef = useRef(cardId);
  const latestEditsRef = useRef({ cardId, updates: unsavedUpdates });
  useScoped(
    () =>
      Effect.sync(() => {
        openCardIdRef.current = cardId;
        latestEditsRef.current = { cardId, updates: unsavedUpdates };
      }),
    [cardId, unsavedUpdates]
  );

  // Every way off a card (a tag or type link, Back, a swipe, the dialog
  // unmounting) resets the edits above, so whatever wasn't saved yet is
  // sent now rather than dropped. Saving first, as the arrows and Close
  // do, leaves nothing here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cleanup must run when the open card changes, and its calls work for any card
  useScoped(
    () =>
      Effect.addFinalizer(() => {
        const { cardId: leftCardId, updates } = latestEditsRef.current;
        if (!leftCardId || updates.length === 0) {
          return Effect.void;
        }
        // Each field is sent on its own, so one refused field doesn't drop
        // the others. The sends outlive the card they left.
        return Effect.forEach(
          updates,
          ({ field, value }) =>
            Effect.sync(() => setSavesInFlight((count) => count + 1)).pipe(
              Effect.andThen(
                updateCardField({ cardId: leftCardId, field, value })
              ),
              Effect.catch((error) =>
                Effect.sync(() => notifySaveFailed(error))
              ),
              Effect.ensuring(
                Effect.sync(() => setSavesInFlight((count) => count - 1))
              ),
              Effect.forkDetach
            ),
          { discard: true }
        );
      }),
    [cardId]
  );

  useScoped(
    () =>
      resource(() => {
        if (!card) {
          return;
        }
        const caughtUp = (Object.keys(savedValues) as TextField[]).filter(
          (field) =>
            savedValues[field] !== undefined &&
            (card[field] ?? "") === savedValues[field]
        );
        if (caughtUp.length === 0) {
          return;
        }
        setSavedValues((prev) => {
          const next = { ...prev };
          for (const field of caughtUp) {
            next[field] = undefined;
          }
          return next;
        });
        setPendingChanges((prev) => {
          const next = { ...prev };
          for (const field of caughtUp) {
            if ((prev[field] ?? "") === (card[field] ?? "")) {
              next[field] = undefined;
            }
          }
          return next;
        });
      }),
    [card, savedValues]
  );

  /** Sends the edits not saved yet; true once they are (or none were). */
  const saveEdits = useCallback(
    ({ silent = false }: { silent?: boolean } = {}): Effect.Effect<boolean> => {
      if (!(cardId && unsavedUpdates.length > 0)) {
        return Effect.succeed(true);
      }
      const updates = unsavedUpdates;
      const isStillOpen = () => openCardIdRef.current === cardId;
      const saved = () => {
        if (!isStillOpen()) {
          return true;
        }
        setIsSaved(true);
        if (!silent) {
          toast.success(t("changesSaved"));
        }
        stopSavedTimer();
        savedTimerRef.current = setTimeout(() => {
          savedTimerRef.current = null;
          setIsSaved(false);
        }, SAVED_CONFIRMATION_MS);
        return true;
      };
      return Effect.sync(() => {
        setSavesInFlight((count) => count + 1);
        setSaveFailed(false);
      }).pipe(
        Effect.andThen(
          Effect.forEach(
            updates,
            ({ field, value }) =>
              updateCardField({ cardId: cardId as string, field, value }).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (isStillOpen()) {
                      setSavedValues((prev) => ({ ...prev, [field]: value }));
                    }
                  })
                )
              ),
            { discard: true }
          )
        ),
        Effect.match({
          onFailure: (error) => {
            if (isStillOpen()) {
              setSaveFailed(true);
            }
            notifySaveFailed(error);
            return false;
          },
          onSuccess: saved,
        }),
        Effect.ensuring(
          Effect.sync(() => setSavesInFlight((count) => count - 1))
        )
      );
    },
    [
      cardId,
      unsavedUpdates,
      updateCardField,
      notifySaveFailed,
      stopSavedTimer,
      t,
    ]
  );
  // For the dialog's handlers, which wait for it.
  const saveChanges = useCallback(
    (options?: { silent?: boolean }) => Effect.runPromise(saveEdits(options)),
    [saveEdits]
  );

  const saveBeforeLeaving = useCallback(() => {
    fire(saveEdits({ silent: true }));
  }, [saveEdits]);
  useWarnBeforeUnload(hasUnsavedChanges || isSaving, saveBeforeLeaving);

  const updateContent = useCallback((content: string) => {
    setPendingChanges((prev) => ({ ...prev, content }));
  }, []);

  const updateNotes = useCallback((notes: string) => {
    setPendingChanges((prev) => ({ ...prev, notes }));
  }, []);

  const updateTitle = useCallback((metadataTitle: string | undefined) => {
    setPendingChanges((prev) => ({ ...prev, metadataTitle }));
  }, []);

  const openLink = useCallback(() => {
    const safeUrl = sanitizeExternalUrl(card?.url);
    if (safeUrl && card) {
      if (onOpenLink) {
        onOpenLink(safeUrl);
      } else if (typeof window !== "undefined") {
        openCardLink(card);
      }
    } else if (card?.url) {
      toast.error(t("unsafeLink"));
    }
  }, [card, onOpenLink, t]);

  // A saved file card names its file; one still uploading has none yet.
  const hasFileObject = Boolean(
    card && isFileCardType(card.type) && card.fileName
  );

  const downloadFile = useCallback(() => {
    if (!(hasFileObject && card?.fileName && cardId)) {
      return;
    }
    setIsDownloading(true);
    fire(
      // The signed URL asks the files host for `attachment` under the file's
      // name, so the browser streams it to disk instead of this page holding
      // the whole file in memory first.
      appCall("getCardFileUrl", { params: { cardId } }).pipe(
        Effect.flatMap(({ url }) =>
          url
            ? Effect.succeed(url)
            : Effect.fail(new Error("This file isn't available to download"))
        ),
        Effect.match({
          onFailure: (error) => {
            captureClientException(error, { operation: "card.download" });
            toast.error(t("failed.downloadFile"));
          },
          onSuccess: (downloadUrl) => {
            const link = document.createElement("a");
            link.href = downloadUrl;
            link.rel = "noopener";
            document.body.appendChild(link);
            link.click();
            link.remove();
          },
        }),
        Effect.ensuring(Effect.sync(() => setIsDownloading(false)))
      )
    );
  }, [hasFileObject, card?.fileName, cardId, t]);

  let saveState: CardSaveState = "idle";
  if (isSaving) {
    saveState = "saving";
  } else if (saveFailed) {
    saveState = "error";
  } else if (hasUnsavedChanges) {
    saveState = "unsaved";
  } else if (isSaved) {
    saveState = "saved";
  }

  const getCurrentValue = useCallback(
    (field: TextField) =>
      pendingChanges[field] === undefined
        ? (card?.[field] ?? undefined)
        : pendingChanges[field],
    [card, pendingChanges]
  );

  return {
    card,
    updateContent,
    updateNotes,
    updateTitle,
    openLink,
    downloadFile,
    saveChanges,
    hasUnsavedChanges,
    getCurrentValue,
    saveState,
    isDownloading,
  };
}
