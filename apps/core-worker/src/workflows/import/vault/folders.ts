import {
  explainInvalidFolderName,
  folderNameKey,
  MAX_FOLDERS_PER_CARD,
  MAX_FOLDERS_PER_USER,
  normalizeFolderName,
} from "@teak/shared/folders";
import type { Doc } from "@teak/shared/model";
import { asc, eq } from "drizzle-orm";
import { readLiveFolders } from "../../../backend/reads/library/folders";
import { folders } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { insertFolder } from "../../../backend/writes/folders/folders";

// The folders an imported card names (`newImportFolderCache` and
// `getOrCreateImportFolderIds` in `folder/folders.ts`): a live manual folder
// of that name, or a new one while the account has room. A smart folder of
// the name, or a name past the cap, files nothing. One batch keeps a cache
// so its cards don't look a folder up twice.

type FolderDoc = Doc<"folders">;

export interface ImportFolderCache {
  count?: number;
  ids: Map<string, string | null>;
}

export const newImportFolderCache = (): ImportFolderCache => ({
  ids: new Map(),
});

/** A copy of the cache, to put back when the card it served rolls back. */
export const snapshotImportFolderCache = (
  cache: ImportFolderCache
): ImportFolderCache => ({
  ...(cache.count === undefined ? {} : { count: cache.count }),
  ids: new Map(cache.ids),
});

export const restoreImportFolderCache = (
  cache: ImportFolderCache,
  snapshot: ImportFolderCache
) => {
  cache.ids = snapshot.ids;
  cache.count = snapshot.count;
};

/** The first live folder with this name key (`by_userId_and_nameKey`). */
const liveFolderNamed = (
  ctx: WriteContext,
  nameKey: string
): FolderDoc | undefined =>
  ctx.docs
    .decode<FolderDoc>(
      folders,
      ctx.docs
        .select(folders)
        .where(eq(folders.nameKey, nameKey))
        .orderBy(asc(folders.creationTime), asc(folders.id))
        .values()
    )
    .find((folder) => folder.deletingAt === undefined);

/** `getOrCreateImportFolderIds`. */
export const getOrCreateImportFolderIds = (
  ctx: WriteContext,
  names: readonly string[],
  cache: ImportFolderCache
): string[] => {
  const ids: string[] = [];
  for (const raw of names) {
    if (explainInvalidFolderName(raw)) {
      continue;
    }
    const name = normalizeFolderName(raw);
    const nameKey = folderNameKey(name);
    let id = cache.ids.get(nameKey);
    if (id === undefined) {
      id = null;
      const existing = liveFolderNamed(ctx, nameKey);
      if (existing) {
        id = existing.kind === "manual" ? existing._id : null;
      } else {
        cache.count ??= readLiveFolders(ctx).length;
        if (cache.count < MAX_FOLDERS_PER_USER) {
          id = insertFolder(ctx, name, undefined, undefined);
          cache.count += 1;
        }
      }
      cache.ids.set(nameKey, id);
    }
    if (id !== null && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids.slice(0, MAX_FOLDERS_PER_CARD);
};
