import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  explainInvalidFolderName,
  FOLDER_ERROR_MESSAGES,
  type FolderColor,
  type FolderKind,
  folderNameKey,
  MAX_FOLDERS_PER_USER,
  normalizeFolderName,
} from "@teak/convex/shared/folders";
import {
  parseSearchQuery,
  renameFolderInSearchQuery,
} from "@teak/convex/shared/search/qualifiers";
import { asc, eq } from "drizzle-orm";
import {
  type FolderSummary,
  folderSummary,
  readLiveFolders,
} from "../../reads/library/folders";
import { normalizeSmartFolderQuery } from "../../reads/library/rulePreview";
import {
  cards,
  folderCardCounts,
  folderCards,
  folders,
} from "../../vault/schema";
import { patchCard } from "../cards/cardWrites";
import {
  folderNotFound,
  requireFolderForUser,
} from "../cards/folderMembership";
import { refuse, type WriteContext } from "../context";
import {
  assertRuleFolderAvailable,
  deleteFolderRuleRows,
  type FolderRuleInput,
  planFolderRuleChange,
  startFolderRuleRun,
} from "./rules";

// Making, editing, deleting and restoring a folder (`folder/folders.ts`).
// A delete hides the folder at once and detaches its cards once Undo's
// window has passed: Convex schedules `deleteFolderBatch` for then, and
// here it is a vault task (`folders.deleteFolderBatch`), whose later batches
// are follow-ups of the same write.

type FolderDoc = Doc<"folders">;

export const FOLDER_DELETE_BATCH_SIZE = 50;
export const FOLDER_DELETE_UNDO_MS = 10_000;
/** The task that detaches a deleted folder's cards. */
export const DELETE_FOLDER_TASK = "folders.deleteFolderBatch";
/** `FOLDER_CARD_COUNT_SHARDS + 1`: the base count and the card shards. */
const FOLDER_CARD_COUNT_ROWS = 5;

const assertValidName = (name: string) => {
  const reason = explainInvalidFolderName(name);
  if (reason) {
    throw refuse("INVALID_INPUT", reason);
  }
};

/** Every folder with this name key (`by_userId_and_nameKey`). */
const foldersNamed = (ctx: WriteContext, nameKey: string): FolderDoc[] =>
  ctx.docs.decode<FolderDoc>(
    folders,
    ctx.docs
      .select(folders)
      .where(eq(folders.nameKey, nameKey))
      .orderBy(asc(folders.creationTime), asc(folders.id))
      .values()
  );

const assertNameAvailable = (
  ctx: WriteContext,
  name: string,
  exceptId?: string
) => {
  for (const folder of foldersNamed(ctx, folderNameKey(name))) {
    if (folder._id !== exceptId && folder.deletingAt === undefined) {
      throw refuse("CONFLICT", FOLDER_ERROR_MESSAGES.DUPLICATE_NAME);
    }
  }
};

const assertFolderLimit = (ctx: WriteContext) => {
  if (readLiveFolders(ctx).length >= MAX_FOLDERS_PER_USER) {
    throw refuse("LIMIT_REACHED", FOLDER_ERROR_MESSAGES.TOO_MANY_FOLDERS);
  }
};

/** `insertFolder`: the folder and its base card count. */
export const insertFolder = (
  ctx: WriteContext,
  name: string,
  color: FolderColor | undefined,
  query: string | undefined
): string => {
  const folderId = ctx.docs.insert(folders, {
    userId: ctx.teakUserId,
    name,
    nameKey: folderNameKey(name),
    ...(color ? { color } : {}),
    ...(query === undefined
      ? { kind: "manual" as const }
      : { kind: "smart" as const, query }),
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  ctx.docs.insert(folderCardCounts, {
    folderId,
    userId: ctx.teakUserId,
    shard: 0,
    count: 0,
  });
  return folderId;
};

const readFolder = (ctx: WriteContext, folderId: string): FolderDoc => {
  const folder = ctx.docs.get<FolderDoc>(folders, folderId);
  if (!folder) {
    throw folderNotFound();
  }
  return folder;
};

export type CreateFolderArgs = FolderRuleInput & {
  color?: FolderColor;
  kind?: FolderKind;
  name: string;
  query?: string;
};

/** `createFolderForUser`. */
export const createFolder = (
  ctx: WriteContext,
  args: CreateFolderArgs
): FolderSummary => {
  assertValidName(args.name);
  const name = normalizeFolderName(args.name);
  const kind = args.kind ?? (args.query === undefined ? "manual" : "smart");
  if (kind === "manual" && args.query !== undefined) {
    throw refuse("INVALID_INPUT", FOLDER_ERROR_MESSAGES.QUERY_ON_MANUAL_FOLDER);
  }
  const query =
    kind === "smart"
      ? normalizeSmartFolderQuery(ctx, args.query ?? "")
      : undefined;
  const rulePlan = planFolderRuleChange(ctx, { kind }, args);
  assertNameAvailable(ctx, name);
  assertFolderLimit(ctx);
  const folderId = insertFolder(ctx, name, args.color, query);
  if (Object.keys(rulePlan.patch).length > 0) {
    ctx.docs.patch(folders, folderId, rulePlan.patch);
  }
  // A new folder has no cards to tag yet; only its search can file some.
  startFolderRuleRun(ctx, readFolder(ctx, folderId), {
    runFile: rulePlan.runFile,
    runTags: false,
  });
  return folderSummary(ctx, readFolder(ctx, folderId));
};

export type UpdateFolderArgs = FolderRuleInput & {
  color?: FolderColor | null;
  folderId: string;
  name?: string;
  query?: string;
};

/**
 * `updateFolderForUser`. A manual folder's new name is written into every
 * search that names it: smart folders' and other folders' rules.
 */
export const updateFolder = (
  ctx: WriteContext,
  args: UpdateFolderArgs
): FolderSummary => {
  const folder = requireFolderForUser(ctx, args.folderId);
  const rulePlan = planFolderRuleChange(ctx, folder, args);
  const patch: Partial<FolderDoc> = { ...rulePlan.patch };
  if (args.query !== undefined) {
    if (folder.kind !== "smart") {
      throw refuse(
        "INVALID_INPUT",
        FOLDER_ERROR_MESSAGES.QUERY_ON_MANUAL_FOLDER
      );
    }
    if (parseSearchQuery(args.query).canonical !== folder.query) {
      patch.query = normalizeSmartFolderQuery(ctx, args.query);
    }
  }
  if (args.name !== undefined) {
    assertValidName(args.name);
    const name = normalizeFolderName(args.name);
    if (name !== folder.name) {
      if (folderNameKey(name) !== folder.nameKey) {
        assertNameAvailable(ctx, name, folder._id);
      }
      patch.name = name;
      patch.nameKey = folderNameKey(name);
    }
  }
  if (args.color !== undefined && (args.color ?? undefined) !== folder.color) {
    patch.color = args.color ?? undefined;
  }
  if (Object.keys(patch).length === 0) {
    return folderSummary(ctx, folder);
  }
  ctx.docs.patch(folders, folder._id, { ...patch, updatedAt: ctx.now });
  if (
    folder.kind === "manual" &&
    patch.nameKey !== undefined &&
    patch.name !== undefined
  ) {
    for (const other of readLiveFolders(ctx)) {
      const otherPatch: Partial<FolderDoc> = {};
      // Read after this update's patch, so a folder's own new search counts.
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
        ctx.docs.patch(folders, other._id, {
          ...otherPatch,
          updatedAt: ctx.now,
        });
      }
    }
  }
  startFolderRuleRun(ctx, readFolder(ctx, folder._id), rulePlan);
  return folderSummary(ctx, readFolder(ctx, folder._id));
};

/**
 * `deleteFolderForUser`: hides the folder now; its cards are detached once
 * Undo's window has passed.
 */
export const deleteFolder = (ctx: WriteContext, folderId: string): string => {
  const folder = requireFolderForUser(ctx, folderId);
  const deletingAt = ctx.now;
  ctx.docs.patch(folders, folder._id, { deletingAt });
  ctx.later(FOLDER_DELETE_UNDO_MS, DELETE_FOLDER_TASK, {
    folderId: folder._id,
    deletingAt,
  });
  return folder._id;
};

/** `restoreFolderForUser`: Undo for a delete, within its window. */
export const restoreFolder = (
  ctx: WriteContext,
  folderId: string
): FolderSummary => {
  const folder = ctx.docs.get<FolderDoc>(folders, folderId);
  if (!folder || folder.userId !== ctx.teakUserId) {
    throw folderNotFound();
  }
  if (folder.deletingAt === undefined) {
    return folderSummary(ctx, folder);
  }
  if (ctx.now >= folder.deletingAt + FOLDER_DELETE_UNDO_MS) {
    throw refuse("CONFLICT", "This folder can no longer be restored");
  }
  assertNameAvailable(ctx, folder.name, folder._id);
  assertFolderLimit(ctx);
  if (folder.hasRules === true) {
    assertRuleFolderAvailable(ctx);
  }
  ctx.docs.patch(folders, folder._id, { deletingAt: undefined });
  return folderSummary(ctx, { ...folder, deletingAt: undefined });
};

/** `deleteFolderCardCounts`. */
const deleteFolderCardCounts = (ctx: WriteContext, folderId: string) => {
  for (const row of ctx.docs.decode<Doc<"folderCardCounts">>(
    folderCardCounts,
    ctx.docs
      .select(folderCardCounts)
      .where(eq(folderCardCounts.folderId, folderId))
      .orderBy(asc(folderCardCounts.shard), asc(folderCardCounts.creationTime))
      .limit(FOLDER_CARD_COUNT_ROWS)
      .values()
  )) {
    ctx.docs.delete(folderCardCounts, row._id);
  }
};

/**
 * `deleteFolderBatch`: takes the deleted folder off a batch of its cards,
 * then its rule rows and counts, then the folder. A delete that was undone
 * (or undone and made again) leaves this batch with nothing to do.
 */
export const deleteFolderBatch = (
  ctx: WriteContext,
  folderId: string,
  deletingAt: number
): void => {
  const folder = ctx.docs.get<FolderDoc>(folders, folderId);
  if (!folder || folder.deletingAt !== deletingAt || ctx.account.deleting) {
    return;
  }
  const rows = ctx.docs.decode<Doc<"folderCards">>(
    folderCards,
    ctx.docs
      .select(folderCards)
      .where(eq(folderCards.folderId, folderId))
      .orderBy(
        asc(folderCards.isDeleted),
        asc(folderCards.isArchived),
        asc(folderCards.cardSavedAt),
        asc(folderCards.creationTime)
      )
      .limit(FOLDER_DELETE_BATCH_SIZE)
      .values()
  );
  for (const row of rows) {
    const card = ctx.docs.get<Doc<"cards">>(cards, row.cardId);
    const remaining = (card?.folderIds ?? []).filter((id) => id !== folderId);
    if (card && remaining.length !== (card.folderIds ?? []).length) {
      patchCard(ctx, card._id, {
        folderIds: remaining.length > 0 ? remaining : undefined,
        updatedAt: ctx.now,
      });
    } else {
      ctx.docs.delete(folderCards, row._id);
    }
  }
  if (
    rows.length === FOLDER_DELETE_BATCH_SIZE ||
    !deleteFolderRuleRows(ctx, folderId)
  ) {
    ctx.schedule(() => deleteFolderBatch(ctx, folderId, deletingAt));
    return;
  }
  deleteFolderCardCounts(ctx, folderId);
  ctx.docs.delete(folders, folderId);
};
