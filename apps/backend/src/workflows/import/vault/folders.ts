import {
  explainInvalidFolderName,
  folderNameKey,
  MAX_FOLDERS_PER_CARD,
  MAX_FOLDERS_PER_USER,
  normalizeFolderName,
} from "@teak/shared/cards/folders";
import { Effect } from "effect";
import type { Doc } from "../../../backend/documents/model";
import { insertFolder } from "../../../backend/folders/folders";
import { readLiveFolders } from "../../../backend/folders/queries";
import { folders } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";

type FolderDoc = Doc<"folders">;

export interface ImportFolderCache {
  count?: number;
  ids: Map<string, string | null>;
}

export const newImportFolderCache = (): ImportFolderCache => ({
  ids: new Map(),
});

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

const liveFolderNamed = Effect.fnUntraced(function* (
  ctx: WriteContext,
  nameKey: string
): Effect.fn.Return<FolderDoc | undefined> {
  return (yield* ctx.docs.all<FolderDoc>(
    folders,
    ctx.docs.sql`WHERE name_key = ${nameKey} ORDER BY creation_time, id`
  )).find((folder) => folder.deletingAt === undefined);
});

export const getOrCreateImportFolderIds = Effect.fnUntraced(function* (
  ctx: WriteContext,
  names: readonly string[],
  cache: ImportFolderCache
): Effect.fn.Return<string[]> {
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
      const existing = yield* liveFolderNamed(ctx, nameKey);
      if (existing) {
        id = existing.kind === "manual" ? existing.id : null;
      } else {
        cache.count ??= (yield* readLiveFolders(ctx)).length;
        if (cache.count < MAX_FOLDERS_PER_USER) {
          id = yield* insertFolder(ctx, name, undefined, undefined);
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
});
