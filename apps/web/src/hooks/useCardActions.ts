import { useTranslations } from "@teak/i18n/react";
import { type CardPinSource, captureEvent } from "@teak/shared/analytics";
import type { BulkCardAction } from "@teak/shared/bulkCardActions";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { doneActionLabel } from "@teak/shared/linkCategories";
import { MAX_PINNED_CARDS } from "@teak/shared/pins";
import { Effect } from "effect";
import { useCallback, useMemo, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { useAppStore } from "@/lib/appStore";
import { fire, useScoped } from "@/lib/scoped";
import { UNDO_TOAST_DURATION_MS } from "../constants/toast";
import {
  allFavorited,
  type BulkFolderTarget,
  type BulkRunResult,
  type BulkUndoStep,
  bulkActionCopy,
  folderUndoSteps,
  runBulkInChunks,
  UNDO_BULK_ACTION,
} from "../lib/bulkCardActions";
import type { CardActionId } from "../lib/cardActions";
import { cachedCard } from "../lib/cardQueryOptimisticUpdates";
import type { ClientCard } from "../lib/cardTypes";
import {
  isPinLimitError,
  isPinned,
  restoredPinOrder,
} from "../lib/pinnedCards";
import {
  useBulkUpdateCards,
  usePermanentDeleteCard,
  useReorderPinnedCards,
  useSetCardPinned,
  useUpdateCardField,
} from "./useCardMutations";
import { usePinnedCards } from "./usePinnedCards";

export interface BulkActionOptions {
  folder?: BulkFolderTarget;
  priorFolderIds?: ReadonlyMap<string, readonly string[]>;
  /** No progress or success toast: the card on screen shows the change. */
  silent?: boolean;
  tags?: string[];
}

export interface BulkDeleteResult {
  deletedCount: number;
  failedIds: string[];
  requestedCount: number;
}

type ActionTarget = Pick<
  ClientCard,
  "id" | "isArchived" | "isFavorited" | "isPinned"
>;

type DoneTarget = Pick<ClientCard, "id" | "completedAt" | "linkCategory">;

/** Archiving or trashing a card unpins it; their Undo pins it again. */
const UNPINNING_ACTIONS: ReadonlySet<BulkCardAction> = new Set([
  "archive",
  "delete",
]);

const succeeded = (run: Effect.Effect<BulkRunResult>) =>
  Effect.map(run, ({ failedIds }) => failedIds.length === 0);

let toastCount = 0;
const nextToastId = () => {
  toastCount += 1;
  return `card-action-${toastCount}`;
};

/**
 * Runs the card actions `lib/cardActions` lists, the same way from every
 * surface: one mutation each, its optimistic update, its toast and Undo, and
 * the analytics event the action has.
 */
export function useCardActions() {
  const client = useAppStore();
  const bulkUpdate = useBulkUpdateCards();
  const updateCardField = useUpdateCardField();
  const permanentDeleteCard = usePermanentDeleteCard();
  const setCardPinned = useSetCardPinned();
  const t = useTranslations("lib.bulkCardActions");
  const tActions = useTranslations("hooks.cardActions");
  const tPins = useTranslations("hooks.pinnedCards");
  const tc = useTranslations("common");
  const reorderPinnedCards = useReorderPinnedCards();
  const pinned = usePinnedCards();
  const pinnedRef = useRef(pinned);
  useScoped(
    () =>
      Effect.sync(() => {
        pinnedRef.current = pinned;
      }),
    [pinned]
  );

  /**
   * Pins `cardIds` again where they were in `before`, the pinned row as it
   * was when an archive or trash unpinned them.
   */
  const restorePins = useCallback(
    (before: readonly string[], cardIds: readonly string[]) =>
      Effect.gen(function* () {
        const restoring = new Set(cardIds);
        const current = pinnedRef.current
          ?.map((card) => card.id as string)
          .filter((id) => !restoring.has(id));
        // A new pin goes first, so the last one goes back first.
        for (const cardId of [...cardIds].reverse()) {
          yield* setCardPinned({ cardId: cardId as string, pinned: true });
        }
        if (current) {
          yield* reorderPinnedCards({
            cardIds: restoredPinOrder(current, before, cardIds) as string[],
          });
        }
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (isPinLimitError(error)) {
              toast.error(tPins("limit", { count: MAX_PINNED_CARDS }));
              return;
            }
            captureClientException(error, { operation: "card.restore_pins" });
            toast.error(tPins("failed.pin"));
          })
        )
      ),
    [reorderPinnedCards, setCardPinned, tPins]
  );

  const runBulk = useCallback(
    (
      action: BulkCardAction,
      cardIds: string[],
      options: BulkActionOptions = {}
    ): Effect.Effect<BulkRunResult> =>
      Effect.gen(function* () {
        const toastId = nextToastId();
        const total = new Set(cardIds).size;
        const pinsBefore = UNPINNING_ACTIONS.has(action)
          ? (pinnedRef.current ?? []).map((card) => card.id as string)
          : [];
        if (total > 1 && !options.silent) {
          toast.loading(bulkActionCopy.progress(action, 0, total, t), {
            id: toastId,
          });
        }

        const result = yield* runBulkInChunks(
          cardIds,
          (chunk) =>
            bulkUpdate({
              cardIds: chunk as string[],
              action,
              tags: options.tags,
              ...(options.folder
                ? {
                    folderId: options.folder.folderId,
                    ...(options.folder.fromFolderId
                      ? {
                          fromFolderId: options.folder.fromFolderId,
                        }
                      : {}),
                  }
                : {}),
            }),
          {
            onError: (error) =>
              captureClientException(error, {
                operation: `card.bulk.${action}`,
              }),
            onProgress: (done, count) => {
              if (count > 1 && done < count && !options.silent) {
                toast.loading(bulkActionCopy.progress(action, done, count, t), {
                  id: toastId,
                });
              }
            },
          }
        );

        const { updatedIds, failedIds } = result;
        const folderName = options.folder?.folderName;
        const plainUndo = UNDO_BULK_ACTION[action];
        let undoSteps: BulkUndoStep[] | undefined;
        if (options.folder) {
          undoSteps = folderUndoSteps(
            action,
            options.folder,
            updatedIds,
            options.priorFolderIds ?? new Map()
          );
        } else if (plainUndo) {
          undoSteps = [{ action: plainUndo, cardIds: updatedIds }];
        }
        const updated = new Set<string>(updatedIds);
        const unpinned = pinsBefore.filter((id) => updated.has(id));
        const runUndo = (steps: BulkUndoStep[]) =>
          Effect.gen(function* () {
            const undone = new Set<string>();
            for (const [index, step] of steps.entries()) {
              const stepResult = yield* runBulk(step.action, step.cardIds, {
                folder: step.folder,
                silent: index < steps.length - 1,
              });
              for (const id of stepResult.updatedIds) {
                undone.add(id);
              }
            }
            const repin = unpinned.filter((id) => undone.has(id));
            if (repin.length > 0) {
              yield* restorePins(pinsBefore, repin);
            }
          });
        if (failedIds.length === 0) {
          if (options.silent) {
            return result;
          }
          toast.success(
            bulkActionCopy.done(action, updatedIds.length, folderName, t),
            {
              id: toastId,
              ...(undoSteps?.length
                ? {
                    action: {
                      label: tc("undo"),
                      onClick: () => fire(runUndo(undoSteps)),
                    },
                    duration: UNDO_TOAST_DURATION_MS,
                  }
                : {}),
            }
          );
        } else {
          toast.error(
            updatedIds.length > 0
              ? bulkActionCopy.partial(
                  action,
                  updatedIds.length,
                  failedIds.length,
                  folderName,
                  t
                )
              : bulkActionCopy.failed(action, t),
            {
              id: toastId,
              action: {
                label: tc("retry"),
                onClick: () => fire(runBulk(action, failedIds, options)),
              },
            }
          );
        }
        return result;
      }),
    [bulkUpdate, restorePins, t, tc]
  );

  /** Deletes cards in Trash forever, with one toast for all. */
  const deleteForever = useCallback(
    (cardIds: string[]): Effect.Effect<BulkDeleteResult> =>
      Effect.gen(function* () {
        const failedIds: string[] = [];
        let deletedCount = 0;
        for (const cardId of cardIds) {
          const deleted = yield* permanentDeleteCard({ id: cardId }).pipe(
            Effect.as(true),
            Effect.catch((error) =>
              Effect.sync(() => {
                captureClientException(error, {
                  operation: "card.permanent_delete",
                });
                return false;
              })
            )
          );
          if (deleted) {
            deletedCount += 1;
          } else {
            failedIds.push(cardId);
          }
        }
        if (deletedCount > 0) {
          toast(tActions("cardsPermanentlyDeleted", { count: deletedCount }));
        }
        if (failedIds.length > 0) {
          toast.error(tActions("permanentDeleteFailed"));
        }
        return { deletedCount, failedIds, requestedCount: cardIds.length };
      }),
    [permanentDeleteCard, tActions]
  );

  /**
   * `source` is where the person pinned it, for `card_pin_toggled`; a pin
   * from no surface the event catalog names sends no event.
   */
  const togglePin = useCallback(
    (
      card: Pick<ActionTarget, "id" | "isPinned">,
      source?: CardPinSource
    ): Effect.Effect<void> => {
      const pinned = !isPinned(card);
      return setCardPinned({ cardId: card.id, pinned }).pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            Effect.sync(() => {
              if (isPinLimitError(error)) {
                toast.error(tPins("limit", { count: MAX_PINNED_CARDS }));
                return;
              }
              captureClientException(error, { operation: "card.pin" });
              toast.error(tPins(pinned ? "failed.pin" : "failed.unpin"));
            }),
          onSuccess: () =>
            Effect.sync(() => {
              if (source) {
                captureEvent("card_pin_toggled", { pinned, source });
              }
            }),
        })
      );
    },
    [setCardPinned, tPins]
  );

  const setDone = useCallback(
    (
      card: DoneTarget,
      done: boolean,
      { isUndo = false } = {}
    ): Effect.Effect<void> => {
      const category = card.linkCategory;
      const verb = doneActionLabel(category);
      return updateCardField({
        cardId: card.id,
        field: done ? "done" : "undone",
      }).pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            Effect.sync(() => {
              captureClientException(error, { operation: "card.done" });
              toast.error(tActions("doneUpdateFailed"));
            }),
          onSuccess: () =>
            Effect.sync(() => {
              captureEvent("card_done_toggled", {
                category: category ?? "none",
                done,
                source: "panel",
              });
              if (isUndo) {
                return;
              }
              toast.success(
                tActions(done ? "markedDone" : "markedNotDone", { verb }),
                {
                  duration: UNDO_TOAST_DURATION_MS,
                  action: {
                    label: tc("undo"),
                    onClick: () => fire(setDone(card, !done, { isUndo: true })),
                  },
                }
              );
            }),
        })
      );
    },
    [tActions, tc, updateCardField]
  );

  return useMemo(() => {
    const toggleFavorite = (cards: ActionTarget[]) =>
      runBulk(
        allFavorited(cards) ? "unfavorite" : "favorite",
        cards.map((card) => card.id),
        { silent: cards.length === 1 }
      );
    const toggleArchive = (card: ActionTarget) =>
      succeeded(runBulk(card.isArchived ? "unarchive" : "archive", [card.id]));
    const moveToTrash = (cardIds: string[]) =>
      succeeded(runBulk("delete", cardIds));
    const restore = (cardIds: string[]) =>
      succeeded(runBulk("restore", cardIds));
    /**
     * Runs one action on one card; true once it has happened. `source` is
     * where it was asked for, for the analytics event the action has.
     */
    const run = (
      id: RunnableCardActionId,
      shown: ActionTarget & DoneTarget,
      source?: CardPinSource
    ): Effect.Effect<boolean> =>
      Effect.suspend(() => {
        // A toggle builds on the card as it is now: a second press can come
        // before the screen shows the first.
        const card = { ...shown, ...cachedCard(client, shown.id) };
        switch (id) {
          case "favorite":
            return succeeded(toggleFavorite([card]));
          case "pin":
            return Effect.as(togglePin(card, source), true);
          case "archive":
            return toggleArchive(card);
          case "moveToTrash":
            return moveToTrash([card.id]);
          case "restore":
            return restore([card.id]);
          case "deleteForever":
            return deleteForever([card.id]).pipe(
              Effect.map(({ failedIds }) => failedIds.length === 0)
            );
          case "done":
            return Effect.as(setDone(card, !card.completedAt), true);
          default:
            return id satisfies never;
        }
      });
    return {
      deleteForever,
      runBulk,
      setDone,
      togglePin,
      moveToTrash,
      restore,
      run,
    };
  }, [client, deleteForever, runBulk, setDone, togglePin]);
}

/** Runs a bulk action on cards, with its toasts and Undo. */
export type RunBulkCardAction = ReturnType<typeof useCardActions>["runBulk"];

/** Where a grid card's action was asked for: its menu, or its key. */
export type CardGridSource = Extract<CardPinSource, "grid" | "shortcut">;

/** The actions the runner does itself; a surface handles the rest. */
export type RunnableCardActionId = Exclude<
  CardActionId,
  "addTags" | "copy" | "select"
>;

/** What a grid hands up: it selects cards and confirms deletes itself. */
export type GridCardAction = Exclude<CardActionId, "copy" | "done" | "select">;
