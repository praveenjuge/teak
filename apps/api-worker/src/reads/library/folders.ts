import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  FOLDER_ERROR_MESSAGES,
  MAX_FOLDERS_PER_USER,
} from "@teak/convex/shared/folders";
import { asc, eq, isNull } from "drizzle-orm";
import { folderCardCounts, folderRuleRuns, folders } from "../../vault/schema";
import { ReadError } from "../appApi";
import type { ReadContext } from "../context";
import { documentFrom, documentsFrom } from "../documents";

// Folders and their rule runs, as `folder/folders.ts`, `folder/lookup.ts`,
// `folder/folderRows.ts` and `folder/rules.ts` read them on Convex.

export type FolderDoc = Doc<"folders">;
type RuleRunDoc = Doc<"folderRuleRuns">;
type VaultReader = Pick<ReadContext, "vault">;

/** `FOLDER_CARD_COUNT_SHARDS`: shard 0 is the base, then 4 card shards. */
const FOLDER_CARD_COUNT_SHARDS = 4;

export interface FolderRules {
  autoFile: { enabled: boolean; query: string } | null;
  autoTags: string[];
}

/** `FolderSummary`: a folder as the apps and `/v1` read it. */
export interface FolderSummary {
  _id: string;
  activeCardCount: number;
  color?: string;
  createdAt: number;
  kind: FolderDoc["kind"];
  name: string;
  query?: string;
  ruleRunId?: string;
  rules?: FolderRules;
  updatedAt: number;
}

/** One vault row by ID, as Convex's `ctx.db.get`. */
const vaultDoc = <D>(
  ctx: VaultReader,
  table: typeof folders | typeof folderRuleRuns,
  id: string
): D | null =>
  documentFrom<D>(
    table,
    ctx.vault.select().from(table).where(eq(table.id, id)).limit(1).values()
  );

const folderRulesOf = (folder: FolderDoc): FolderRules => ({
  autoTags: folder.autoTags ?? [],
  autoFile:
    folder.autoFileQuery === undefined
      ? null
      : {
          query: folder.autoFileQuery,
          enabled: folder.autoFilePaused !== true,
        },
});

/** `readFolderCardCount`: the shards' sum, never below zero. */
const readFolderCardCount = (ctx: VaultReader, folderId: string): number => {
  const rows = ctx.vault
    .select({ count: folderCardCounts.count })
    .from(folderCardCounts)
    .where(eq(folderCardCounts.folderId, folderId))
    .orderBy(
      asc(folderCardCounts.shard),
      asc(folderCardCounts.creationTime),
      asc(folderCardCounts.id)
    )
    .limit(FOLDER_CARD_COUNT_SHARDS + 1)
    .all();
  return Math.max(
    0,
    rows.reduce((sum, row) => sum + row.count, 0)
  );
};

/** `loadFolderSummary`. */
export const folderSummary = (
  ctx: VaultReader,
  folder: FolderDoc
): FolderSummary => ({
  _id: folder._id,
  name: folder.name,
  ...(folder.color ? { color: folder.color } : {}),
  kind: folder.kind,
  ...(folder.kind === "smart"
    ? { query: folder.query ?? "" }
    : { rules: folderRulesOf(folder) }),
  ...(folder.ruleRunId ? { ruleRunId: folder.ruleRunId } : {}),
  activeCardCount: readFolderCardCount(ctx, folder._id),
  createdAt: folder.createdAt,
  updatedAt: folder.updatedAt,
});

/**
 * `readLiveFolders`: folders not being deleted, oldest first, one past the
 * limit at most.
 */
export const readLiveFolders = (ctx: VaultReader): FolderDoc[] =>
  documentsFrom<FolderDoc>(
    folders,
    ctx.vault
      .select()
      .from(folders)
      .where(isNull(folders.deletingAt))
      .orderBy(
        asc(folders.createdAt),
        asc(folders.creationTime),
        asc(folders.id)
      )
      .limit(MAX_FOLDERS_PER_USER + 1)
      .values()
  );

/** `listFoldersForUser`: by name, ignoring case and accents, then age. */
export const listFolders = (ctx: VaultReader): FolderSummary[] =>
  readLiveFolders(ctx)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
        a.createdAt - b.createdAt
    )
    .map((folder) => folderSummary(ctx, folder));

/** `getFolderForUser`: the user's folder, unless it is being deleted. */
export const getOwnFolder = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  folderId: string
): FolderDoc | null => {
  const folder = vaultDoc<FolderDoc>(ctx, folders, folderId);
  return folder &&
    folder.userId === ctx.teakUserId &&
    folder.deletingAt === undefined
    ? folder
    : null;
};

/** `requireFolderForUser`. */
export const requireOwnFolder = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  folderId: string
): FolderDoc => {
  const folder = getOwnFolder(ctx, folderId);
  if (!folder) {
    throw new ReadError({
      code: "NOT_FOUND",
      message: FOLDER_ERROR_MESSAGES.NOT_FOUND,
    });
  }
  return folder;
};

/** `FolderRuleRunSummary`. */
export interface FolderRuleRunSummary {
  _id: string;
  canUndo: boolean;
  changedCount: number;
  completedAt?: number;
  createdAt: number;
  filedCount: number;
  folderId: string;
  status: RuleRunDoc["status"];
  taggedCount: number;
}

/** `toFolderRuleRunSummary`. */
const ruleRunSummary = (
  run: RuleRunDoc,
  now: number
): FolderRuleRunSummary => ({
  _id: run._id,
  folderId: run.folderId,
  status: run.status,
  filedCount: run.filedCount,
  taggedCount: run.taggedCount,
  changedCount: run.changedCount ?? Math.max(run.filedCount, run.taggedCount),
  createdAt: run.createdAt,
  ...(run.completedAt === undefined ? {} : { completedAt: run.completedAt }),
  canUndo:
    (run.status === "done" || run.status === "superseded") &&
    run.filedCount + run.taggedCount > 0 &&
    now < run.expiresAt,
});

/** The user's run of the folder's rules, or null. */
export const findRuleRun = (
  ctx: Pick<ReadContext, "now" | "teakUserId" | "vault">,
  folderId: string,
  runId: string
): FolderRuleRunSummary | null => {
  const run = vaultDoc<RuleRunDoc>(ctx, folderRuleRuns, runId);
  return run && run.userId === ctx.teakUserId && run.folderId === folderId
    ? ruleRunSummary(run, ctx.now)
    : null;
};

/** `getFolderRuleRunForUser`: the run, or NOT_FOUND. */
export const requireRuleRun = (
  ctx: Pick<ReadContext, "now" | "teakUserId" | "vault">,
  folderId: string,
  runId: string
): FolderRuleRunSummary => {
  const run = findRuleRun(ctx, folderId, runId);
  if (!run) {
    throw new ReadError({
      code: "NOT_FOUND",
      message: FOLDER_ERROR_MESSAGES.RULE_RUN_NOT_FOUND,
    });
  }
  return run;
};
