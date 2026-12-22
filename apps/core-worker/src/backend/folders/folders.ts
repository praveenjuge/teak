import type { Doc } from "@teak/api/appApi/model";
import {
  explainInvalidFolderName,
  FOLDER_ERROR_MESSAGES,
  type FolderColor,
  type FolderKind,
  folderNameKey,
  MAX_FOLDERS_PER_USER,
  normalizeFolderName,
} from "@teak/shared/folders";
import {
  parseSearchQuery,
  renameFolderInSearchQuery,
} from "@teak/shared/search/qualifiers";
import { Effect } from "effect";
import { patchCard } from "../cards/cardWrites";
import {
  folderNotFound,
  requireFolderForUser,
} from "../cards/folderMembership";
import type { ReadError } from "../reads/appApi";
import { cards, folderCards, folders } from "../vault/schema";
import { refuse, type WriteContext } from "../writes/context";
import { type FolderSummary, folderSummary, readLiveFolders } from "./queries";
import { normalizeSmartFolderQuery } from "./rulePreview";
import {
  assertRuleFolderAvailable,
  deleteFolderRuleRows,
  type FolderRuleInput,
  planFolderRuleChange,
  startFolderRuleRun,
} from "./rules";

type FolderDoc = Doc<"folders">;

export const FOLDER_DELETE_BATCH_SIZE = 50;
export const FOLDER_DELETE_UNDO_MS = 10_000;
export const DELETE_FOLDER_TASK = "folders.deleteFolderBatch";

const assertValidName = Effect.fnUntraced(function* (name: string) {
  const reason = explainInvalidFolderName(name);
  if (reason) {
    return yield* Effect.fail(refuse("INVALID_INPUT", reason));
  }
});

const foldersNamed = (
  ctx: WriteContext,
  nameKey: string
): Effect.Effect<FolderDoc[]> =>
  ctx.docs.all<FolderDoc>(
    folders,
    ctx.docs.sql`WHERE name_key = ${nameKey} ORDER BY creation_time, id`
  );

const assertNameAvailable = Effect.fnUntraced(function* (
  ctx: WriteContext,
  name: string,
  exceptId?: string
) {
  for (const folder of yield* foldersNamed(ctx, folderNameKey(name))) {
    if (folder._id !== exceptId && folder.deletingAt === undefined) {
      return yield* Effect.fail(
        refuse("CONFLICT", FOLDER_ERROR_MESSAGES.DUPLICATE_NAME)
      );
    }
  }
});

const assertFolderLimit = Effect.fnUntraced(function* (ctx: WriteContext) {
  if ((yield* readLiveFolders(ctx)).length >= MAX_FOLDERS_PER_USER) {
    return yield* Effect.fail(
      refuse("LIMIT_REACHED", FOLDER_ERROR_MESSAGES.TOO_MANY_FOLDERS)
    );
  }
});

export const insertFolder = Effect.fnUntraced(function* (
  ctx: WriteContext,
  name: string,
  color: FolderColor | undefined,
  query: string | undefined
): Effect.fn.Return<string> {
  const folderId = yield* ctx.docs.insert(folders, {
    name,
    nameKey: folderNameKey(name),
    ...(color ? { color } : {}),
    ...(query === undefined
      ? { kind: "manual" as const }
      : { kind: "smart" as const, query }),
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  return folderId;
});

const readFolder = Effect.fnUntraced(function* (
  ctx: WriteContext,
  folderId: string
): Effect.fn.Return<FolderDoc, ReadError> {
  const folder = yield* ctx.docs.get<FolderDoc>(folders, folderId);
  if (!folder) {
    return yield* Effect.fail(folderNotFound());
  }
  return folder;
});

export type CreateFolderArgs = FolderRuleInput & {
  color?: FolderColor;
  kind?: FolderKind;
  name: string;
  query?: string;
};

export const createFolder = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: CreateFolderArgs
): Effect.fn.Return<FolderSummary, ReadError> {
  yield* assertValidName(args.name);
  const name = normalizeFolderName(args.name);
  const kind = args.kind ?? (args.query === undefined ? "manual" : "smart");
  if (kind === "manual" && args.query !== undefined) {
    return yield* Effect.fail(
      refuse("INVALID_INPUT", FOLDER_ERROR_MESSAGES.QUERY_ON_MANUAL_FOLDER)
    );
  }
  const query =
    kind === "smart"
      ? yield* normalizeSmartFolderQuery(ctx, args.query ?? "")
      : undefined;
  const rulePlan = yield* planFolderRuleChange(ctx, { kind }, args);
  yield* assertNameAvailable(ctx, name);
  yield* assertFolderLimit(ctx);
  const folderId = yield* insertFolder(ctx, name, args.color, query);
  if (Object.keys(rulePlan.patch).length > 0) {
    yield* ctx.docs.patch(folders, folderId, rulePlan.patch);
  }
  yield* startFolderRuleRun(ctx, yield* readFolder(ctx, folderId), {
    runFile: rulePlan.runFile,
    runTags: false,
  });
  return yield* folderSummary(ctx, yield* readFolder(ctx, folderId));
});

export type UpdateFolderArgs = FolderRuleInput & {
  color?: FolderColor | null;
  folderId: string;
  name?: string;
  query?: string;
};

export const updateFolder = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: UpdateFolderArgs
): Effect.fn.Return<FolderSummary, ReadError> {
  const folder = yield* requireFolderForUser(ctx, args.folderId);
  const rulePlan = yield* planFolderRuleChange(ctx, folder, args);
  const patch: Partial<FolderDoc> = { ...rulePlan.patch };
  if (args.query !== undefined) {
    if (folder.kind !== "smart") {
      return yield* Effect.fail(
        refuse("INVALID_INPUT", FOLDER_ERROR_MESSAGES.QUERY_ON_MANUAL_FOLDER)
      );
    }
    if (parseSearchQuery(args.query).canonical !== folder.query) {
      patch.query = yield* normalizeSmartFolderQuery(ctx, args.query);
    }
  }
  if (args.name !== undefined) {
    yield* assertValidName(args.name);
    const name = normalizeFolderName(args.name);
    if (name !== folder.name) {
      if (folderNameKey(name) !== folder.nameKey) {
        yield* assertNameAvailable(ctx, name, folder._id);
      }
      patch.name = name;
      patch.nameKey = folderNameKey(name);
    }
  }
  if (args.color !== undefined && (args.color ?? undefined) !== folder.color) {
    patch.color = args.color ?? undefined;
  }
  if (Object.keys(patch).length === 0) {
    return yield* folderSummary(ctx, folder);
  }
  yield* ctx.docs.patch(folders, folder._id, { ...patch, updatedAt: ctx.now });
  if (
    folder.kind === "manual" &&
    patch.nameKey !== undefined &&
    patch.name !== undefined
  ) {
    for (const other of yield* readLiveFolders(ctx)) {
      const otherPatch: Partial<FolderDoc> = {};
      const { autoFileQuery } = other;
      if (other.kind === "smart" && other.query !== undefined) {
        const query = renameFolderInSearchQuery(
          other.query,
          folder.nameKey,
          patch.name
        );
        if (query !== other.query) {
          otherPatch.query = query;
        }
      }
      if (autoFileQuery !== undefined) {
        const renamed = renameFolderInSearchQuery(
          autoFileQuery,
          folder.nameKey,
          patch.name
        );
        if (renamed !== autoFileQuery) {
          otherPatch.autoFileQuery = renamed;
        }
      }
      if (Object.keys(otherPatch).length > 0) {
        yield* ctx.docs.patch(folders, other._id, {
          ...otherPatch,
          updatedAt: ctx.now,
        });
      }
    }
  }
  yield* startFolderRuleRun(ctx, yield* readFolder(ctx, folder._id), rulePlan);
  return yield* folderSummary(ctx, yield* readFolder(ctx, folder._id));
});

export const deleteFolder = Effect.fnUntraced(function* (
  ctx: WriteContext,
  folderId: string
): Effect.fn.Return<string, ReadError> {
  const folder = yield* requireFolderForUser(ctx, folderId);
  const deletingAt = ctx.now;
  yield* ctx.docs.patch(folders, folder._id, { deletingAt });
  yield* ctx.later(FOLDER_DELETE_UNDO_MS, DELETE_FOLDER_TASK, {
    folderId: folder._id,
    deletingAt,
  });
  return folder._id;
});

export const restoreFolder = Effect.fnUntraced(function* (
  ctx: WriteContext,
  folderId: string
): Effect.fn.Return<FolderSummary, ReadError> {
  const folder = yield* ctx.docs.get<FolderDoc>(folders, folderId);
  if (!folder) {
    return yield* Effect.fail(folderNotFound());
  }
  if (folder.deletingAt === undefined) {
    return yield* folderSummary(ctx, folder);
  }
  if (ctx.now >= folder.deletingAt + FOLDER_DELETE_UNDO_MS) {
    return yield* Effect.fail(
      refuse("CONFLICT", "This folder can no longer be restored")
    );
  }
  yield* assertNameAvailable(ctx, folder.name, folder._id);
  yield* assertFolderLimit(ctx);
  if (folder.hasRules === true) {
    yield* assertRuleFolderAvailable(ctx);
  }
  yield* ctx.docs.patch(folders, folder._id, { deletingAt: undefined });
  return yield* folderSummary(ctx, { ...folder, deletingAt: undefined });
});

export const deleteFolderBatch = Effect.fnUntraced(function* (
  ctx: WriteContext,
  folderId: string,
  deletingAt: number
): Effect.fn.Return<void> {
  const folder = yield* ctx.docs.get<FolderDoc>(folders, folderId);
  if (!folder || folder.deletingAt !== deletingAt || ctx.account.deleting) {
    return;
  }
  const rows = yield* ctx.docs.all<Doc<"folderCards">>(
    folderCards,
    ctx.docs
      .sql`WHERE folder_id = ${folderId} ORDER BY is_deleted, is_archived, card_saved_at, creation_time LIMIT ${FOLDER_DELETE_BATCH_SIZE}`
  );
  for (const row of rows) {
    const card = yield* ctx.docs.get<Doc<"cards">>(cards, row.cardId);
    const remaining = (card?.folderIds ?? []).filter((id) => id !== folderId);
    if (card && remaining.length !== (card.folderIds ?? []).length) {
      yield* patchCard(ctx, card._id, {
        folderIds: remaining.length > 0 ? remaining : undefined,
        updatedAt: ctx.now,
      });
    } else {
      yield* ctx.docs.delete(folderCards, row._id);
    }
  }
  if (
    rows.length === FOLDER_DELETE_BATCH_SIZE ||
    !(yield* deleteFolderRuleRows(ctx, folderId))
  ) {
    yield* ctx.schedule(deleteFolderBatch(ctx, folderId, deletingAt));
    return;
  }
  yield* ctx.docs.delete(folders, folderId);
});
