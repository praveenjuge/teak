import type { TeakTranslator } from "@teak/i18n";
import {
  type BulkCardAction,
  MAX_BULK_CARD_IDS,
} from "@teak/shared/bulkCardActions";
import { Effect } from "effect";
import type { ClientCard } from "@/lib/cardTypes";
import { clipFolderName } from "./clipFolderName";

export type BulkCopyTranslator = TeakTranslator<"lib.bulkCardActions">;

export interface BulkFolderTarget {
  folderId: string;
  folderName: string;
  fromFolderId?: string;
  fromFolderName?: string;
}

/** One request per this many cards: the most the server takes at once. */
export const BULK_CHUNK_SIZE = MAX_BULK_CARD_IDS;

export const UNDO_BULK_ACTION: Partial<Record<BulkCardAction, BulkCardAction>> =
  {
    archive: "unarchive",
    unarchive: "archive",
    delete: "restore",
  };

export interface BulkUndoStep {
  action: BulkCardAction;
  cardIds: string[];
  folder?: BulkFolderTarget;
}

export const folderUndoSteps = (
  action: BulkCardAction,
  target: BulkFolderTarget,
  updatedIds: readonly string[],
  before: ReadonlyMap<string, readonly string[]>
): BulkUndoStep[] | undefined => {
  const had = (cardId: string, folderId: string) =>
    (before.get(cardId) ?? []).includes(folderId);
  const destination = {
    folderId: target.folderId,
    folderName: target.folderName,
  };
  let steps: BulkUndoStep[];
  if (action === "addToFolder") {
    steps = [
      {
        action: "removeFromFolder",
        cardIds: updatedIds.filter((id) => !had(id, target.folderId)),
        folder: destination,
      },
    ];
  } else if (action === "removeFromFolder") {
    steps = [
      {
        action: "addToFolder",
        cardIds: updatedIds.filter((id) => had(id, target.folderId)),
        folder: destination,
      },
    ];
  } else if (action === "moveToFolder" && target.fromFolderId) {
    const source = target.fromFolderId;
    steps = [
      {
        action: "removeFromFolder",
        cardIds: updatedIds.filter((id) => !had(id, target.folderId)),
        folder: destination,
      },
      {
        action: "addToFolder",
        cardIds: updatedIds.filter((id) => had(id, source)),
        folder: {
          folderId: source,
          folderName: target.fromFolderName ?? "",
        },
      },
    ];
  } else {
    return;
  }
  return steps.filter((step) => step.cardIds.length > 0);
};

type FolderAction = "addToFolder" | "removeFromFolder" | "moveToFolder";

const UNNAMED_FOLDER_DONE = {
  addToFolder: "addToUnnamedFolder",
  removeFromFolder: "removeFromUnnamedFolder",
  moveToFolder: "moveToUnnamedFolder",
} as const satisfies Record<FolderAction, string>;

const isFolderAction = (action: BulkCardAction): action is FolderAction =>
  action in UNNAMED_FOLDER_DONE;

const doneMessage = (
  action: BulkCardAction,
  count: number,
  folder: string | undefined,
  t: BulkCopyTranslator
) => {
  if (!isFolderAction(action)) {
    return t(`done.${action}`, { count });
  }
  return folder
    ? t(`done.${action}`, { count, folder: clipFolderName(folder) })
    : t(`done.${UNNAMED_FOLDER_DONE[action]}`, { count });
};

/**
 * Toast text for a bulk action. A folder action without a folder name says
 * "the folder".
 */
export const bulkActionCopy = {
  progress: (
    action: BulkCardAction,
    done: number,
    total: number,
    t: BulkCopyTranslator
  ) => t(`progress.${action}`, { done, total }),
  done: (
    action: BulkCardAction,
    count: number,
    folder: string | undefined,
    t: BulkCopyTranslator
  ) => doneMessage(action, count, folder, t),
  partial: (
    action: BulkCardAction,
    updated: number,
    failed: number,
    folder: string | undefined,
    t: BulkCopyTranslator
  ) => t("partial", { done: doneMessage(action, updated, folder, t), failed }),
  failed: (action: BulkCardAction, t: BulkCopyTranslator) =>
    t(`failed.${action}`),
};

export interface BulkRunResult {
  failedIds: string[];
  updatedIds: string[];
}

/**
 * Sends `cardIds` a chunk at a time, in order. A chunk that fails outright
 * counts its cards as failed (`onError` hears why) and the rest still go.
 */
export const runBulkInChunks = <R>(
  cardIds: readonly string[],
  send: (chunk: string[]) => Effect.Effect<BulkRunResult, unknown, R>,
  {
    chunkSize = BULK_CHUNK_SIZE,
    onError,
    onProgress,
  }: {
    chunkSize?: number;
    onError?: (error: unknown) => void;
    onProgress?: (done: number, total: number) => void;
  } = {}
): Effect.Effect<BulkRunResult, never, R> =>
  Effect.gen(function* () {
    const ids = Array.from(new Set(cardIds));
    const updatedIds: string[] = [];
    const failedIds: string[] = [];
    for (let start = 0; start < ids.length; start += chunkSize) {
      const chunk = ids.slice(start, start + chunkSize);
      const result = yield* send(chunk).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            onError?.(error);
            return { failedIds: chunk, updatedIds: [] };
          })
        )
      );
      updatedIds.push(...result.updatedIds);
      failedIds.push(...result.failedIds);
      onProgress?.(Math.min(start + chunk.length, ids.length), ids.length);
    }
    return { updatedIds, failedIds };
  });

export const collectCardLinks = (cards: readonly ClientCard[]): string[] =>
  Array.from(
    new Set(
      cards
        .map((card) => card.url?.trim())
        .filter((url): url is string => Boolean(url))
    )
  );

/** Whether there are cards and every one is a favorite. */
export const allFavorited = (cards: readonly { isFavorited?: boolean }[]) =>
  cards.length > 0 && cards.every((card) => card.isFavorited === true);
