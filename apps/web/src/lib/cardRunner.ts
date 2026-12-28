import {
  type CardPinSource,
  captureEvent,
} from "@teak/shared/telemetry/analytics";
import type { BulkCardAction } from "@teak/shared/cards/bulkCardActions";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { doneActionLabel } from "@teak/shared/cards/linkCategories";
import { MAX_PINNED_CARDS } from "@teak/shared/cards/pins";
import { Context, Effect, Layer } from "effect";
import { toast } from "@/components/ui/toast";
import {
  bulkUpdateCards,
  cachedPins,
  permanentDeleteCard as deleteCardForever,
  setCardPinned as pinCard,
  reorderPinnedCards as reorderPins,
  writeCardField,
} from "@/lib/cardMutations";
import { UNDO_TOAST_DURATION_MS } from "../constants/toast";
import type { AppStore } from "./appStore";
import { StoreService, writeTo } from "./appStore/ui";
import {
  allFavorited,
  type BulkFolderTarget,
  type BulkRunResult,
  type BulkUndoStep,
  bulkActionCopy,
  folderUndoSteps,
  runBulkInChunks,
  UNDO_BULK_ACTION,
} from "./bulkCardActions";
import type { CardActionId } from "./cardActions";
import { cachedCard } from "./cardQueryOptimisticUpdates";
import type { ClientCard } from "./cardTypes";
import { currentTranslations, type Translations } from "./i18n";
import { isPinLimitError, isPinned, restoredPinOrder } from "./pinnedCards";
import { fire } from "./scoped";

export interface BulkActionOptions {
  folder?: BulkFolderTarget;
  priorFolderIds?: ReadonlyMap<string, readonly string[]>;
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
 * What a card's menu, keys, dialog and the selection bar do to cards: each
 * says how it went in a notification, with Undo or Retry where they apply.
 */
export const makeCardRunner = (store: AppStore, words: () => Translations) => {
  const bulkUpdate = writeTo(store, bulkUpdateCards);
  const updateCardField = writeCardField(store);
  const permanentDeleteCard = writeTo(store, deleteCardForever);
  const setCardPinned = writeTo(store, pinCard);
  const reorderPinnedCards = writeTo(store, reorderPins);
  const actionWords = () => words().t("hooks.cardActions");
  const bulkWords = () => words().t("lib.bulkCardActions");
  const commonWords = () => words().t("common");
  const pinWords = () => words().t("hooks.pinnedCards");
  const pinnedIds = () => cachedPins(store)?.map((card) => card.id as string);

  const restorePins = (before: readonly string[], cardIds: readonly string[]) =>
    Effect.gen(function* () {
      const restoring = new Set(cardIds);
      const current = pinnedIds()?.filter((id) => !restoring.has(id));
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
            toast.error(pinWords()("limit", { count: MAX_PINNED_CARDS }));
            return;
          }
          captureClientException(error, { operation: "card.restore_pins" });
          toast.error(pinWords()("failed.pin"));
        })
      )
    );

  const runBulk = (
    action: BulkCardAction,
    cardIds: string[],
    options: BulkActionOptions = {}
  ): Effect.Effect<BulkRunResult> =>
    Effect.gen(function* () {
      const toastId = nextToastId();
      const total = new Set(cardIds).size;
      const pinsBefore = UNPINNING_ACTIONS.has(action)
        ? [...(pinnedIds() ?? [])]
        : [];
      if (total > 1 && !options.silent) {
        toast.loading(bulkActionCopy.progress(action, 0, total, bulkWords()), {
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
              toast.loading(
                bulkActionCopy.progress(action, done, count, bulkWords()),
                {
                  id: toastId,
                }
              );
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
          bulkActionCopy.done(
            action,
            updatedIds.length,
            folderName,
            bulkWords()
          ),
          {
            id: toastId,
            ...(undoSteps?.length
              ? {
                  action: {
                    label: commonWords()("undo"),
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
                bulkWords()
              )
            : bulkActionCopy.failed(action, bulkWords()),
          {
            id: toastId,
            action: {
              label: commonWords()("retry"),
              onClick: () => fire(runBulk(action, failedIds, options)),
            },
          }
        );
      }
      return result;
    });

  const deleteForever = (cardIds: string[]): Effect.Effect<BulkDeleteResult> =>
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
        toast(
          actionWords()("cardsPermanentlyDeleted", { count: deletedCount })
        );
      }
      if (failedIds.length > 0) {
        toast.error(actionWords()("permanentDeleteFailed"));
      }
      return { deletedCount, failedIds, requestedCount: cardIds.length };
    });

  const togglePin = (
    card: Pick<ActionTarget, "id" | "isPinned">,
    source?: CardPinSource
  ): Effect.Effect<void> => {
    const pinned = !isPinned(card);
    return setCardPinned({ cardId: card.id, pinned }).pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          Effect.sync(() => {
            if (isPinLimitError(error)) {
              toast.error(pinWords()("limit", { count: MAX_PINNED_CARDS }));
              return;
            }
            captureClientException(error, { operation: "card.pin" });
            toast.error(pinWords()(pinned ? "failed.pin" : "failed.unpin"));
          }),
        onSuccess: () =>
          Effect.sync(() => {
            if (source) {
              captureEvent("card_pin_toggled", { pinned, source });
            }
          }),
      })
    );
  };

  const setDone = (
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
            toast.error(actionWords()("doneUpdateFailed"));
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
              actionWords()(done ? "markedDone" : "markedNotDone", { verb }),
              {
                duration: UNDO_TOAST_DURATION_MS,
                action: {
                  label: commonWords()("undo"),
                  onClick: () => fire(setDone(card, !done, { isUndo: true })),
                },
              }
            );
          }),
      })
    );
  };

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
  const restore = (cardIds: string[]) => succeeded(runBulk("restore", cardIds));
  const run = (
    id: RunnableCardActionId,
    shown: ActionTarget & DoneTarget,
    source?: CardPinSource
  ): Effect.Effect<boolean> =>
    Effect.suspend(() => {
      const card = { ...shown, ...cachedCard(store, shown.id) };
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
};

export type CardRunner = ReturnType<typeof makeCardRunner>;

export class CardRunners extends Context.Service<CardRunners, CardRunner>()(
  "@teak/web/CardRunners"
) {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      return makeCardRunner(yield* StoreService, yield* currentTranslations);
    })
  );
}

export type RunBulkCardAction = CardRunner["runBulk"];

export type CardGridSource = Extract<CardPinSource, "grid" | "shortcut">;

export type RunnableCardActionId = Exclude<
  CardActionId,
  "addTags" | "copy" | "select"
>;

export type GridCardAction = Exclude<CardActionId, "copy" | "done" | "select">;
