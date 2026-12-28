import type { LibraryChange } from "@teak/api/live";
import type { V1Result } from "@teak/api/operations";
import { writeState } from "./appQueryClient";
import type { AppStore, QueryKey } from "./appStore/store";
import { accountQueries } from "./queries/account";
import { folderQueries } from "./queries/folders";
import { ReadKey } from "./readKeys";

// The card count and the folders a live change brings along, put where they
// show, so the account and the folders aren't read again after each change.

type Folder = V1Result<"listFolders">["items"][number];

/**
 * Whether what a change brought may take the place of what `key`'s reads
 * hold: one under way may answer from before the change, and a write that is
 * running has its own state on screen.
 */
const canShow = (store: AppStore, key: QueryKey) =>
  writeState(store, key).running === 0 &&
  store.findAll({ queryKey: key }).every((entry) => !entry.reading);

const showCardCount = (store: AppStore, cardCount: number) => {
  const { queryKey } = accountQueries.me();
  if (!canShow(store, queryKey)) {
    return false;
  }
  store.setQueryData(queryKey, (held) => {
    if (!held) {
      return held;
    }
    const limit = held.data.cardLimit ?? null;
    return {
      ...held,
      data: {
        ...held.data,
        canCreateCard: limit === null || cardCount < limit,
        cardCount,
      },
    };
  });
  return true;
};

const showFolders = (store: AppStore, folders: readonly Folder[]) => {
  const { queryKey } = folderQueries.list();
  const opened = store.findAll({ queryKey: ["app", "getFolder"] });
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const idOf = (key: QueryKey) =>
    (key[2] as { params?: { folderId?: string } } | undefined)?.params
      ?.folderId ?? "";
  if (!(
    canShow(store, queryKey) &&
    canShow(store, ["app", "getFolder"]) &&
    opened.every((entry) => byId.has(idOf(entry.queryKey)))
  )) {
    return false;
  }
  store.setQueryData(queryKey, (held) =>
    held ? { ...held, items: [...folders] } : held
  );
  for (const entry of opened) {
    store.setQueryData<Folder | null>(entry.queryKey, (held) =>
      held === undefined ? held : byId.get(idOf(entry.queryKey))
    );
  }
  return true;
};

/**
 * Shows the counts `change` brought, and answers the `Reactivity` keys left
 * to read: its tables' own, less the folders shown here, and the counts it
 * should have brought but didn't (from an older server, or a failed read).
 */
export const showLiveCounts = (
  store: AppStore,
  { cardCount, cardIds, folders, tables }: LibraryChange
): string[] => {
  const left = new Set<string>(tables);
  if (cardCount === undefined) {
    if (cardIds.length > 0) {
      left.add(ReadKey.cardCount).add(ReadKey.folderCards);
    }
  } else if (!showCardCount(store, cardCount)) {
    left.add(ReadKey.cardCount);
  }
  if (folders && showFolders(store, folders as readonly Folder[])) {
    left.delete(ReadKey.folderCards);
    if (left.delete(ReadKey.folders)) {
      left.add(ReadKey.folderRules);
    }
  }
  return [...left];
};
