import {
  FOLDER_ERROR_MESSAGES,
  MAX_FOLDERS_PER_USER,
} from "@teak/shared/cards/folders";
import { Effect } from "effect";
import type { Doc } from "../documents/model";
import { ReadError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { folderRuleRuns, folders } from "../vault/schema";
import { vaultDocumentById, vaultDocuments, vaultRow } from "../vault/vaultSql";
import type { VaultDoc } from "../writes/store";

export type FolderDoc = Doc<"folders">;
type RuleRunDoc = Doc<"folderRuleRuns">;
type VaultReader = Pick<ReadContext, "vault">;

export interface FolderRules {
  autoFile: { enabled: boolean; query: string } | null;
  autoTags: string[];
}

export interface FolderSummary {
  activeCardCount: number;
  color?: string;
  createdAt: number;
  id: string;
  kind: FolderDoc["kind"];
  name: string;
  query?: string;
  ruleRunId?: string;
  rules?: FolderRules;
  updatedAt: number;
}

const vaultDoc = <D extends VaultDoc>(
  ctx: VaultReader,
  table: typeof folders | typeof folderRuleRuns,
  id: string
): Effect.Effect<D | null> => vaultDocumentById<D>(ctx.vault, table, id);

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

const readFolderCardCount = Effect.fnUntraced(function* (
  ctx: VaultReader,
  folderId: string
): Effect.fn.Return<number> {
  const { sql } = ctx.vault;
  return (
    (yield* vaultRow<{ n: number }>(
      sql`SELECT count(*) AS n FROM folder_cards WHERE folder_id = ${folderId} AND is_deleted IS NULL AND is_archived IS NULL`
    ))?.n ?? 0
  );
});

export const folderSummary = Effect.fnUntraced(function* (
  ctx: VaultReader,
  folder: FolderDoc
): Effect.fn.Return<FolderSummary> {
  return {
    id: folder.id,
    name: folder.name,
    ...(folder.color ? { color: folder.color } : {}),
    kind: folder.kind,
    ...(folder.kind === "smart"
      ? { query: folder.query ?? "" }
      : { rules: folderRulesOf(folder) }),
    ...(folder.ruleRunId ? { ruleRunId: folder.ruleRunId } : {}),
    activeCardCount: yield* readFolderCardCount(ctx, folder.id),
    createdAt: folder.createdAt,
    updatedAt: folder.updatedAt,
  };
});

export const readLiveFolders = Effect.fnUntraced(function* (
  ctx: VaultReader
): Effect.fn.Return<FolderDoc[]> {
  const { sql } = ctx.vault;
  return yield* vaultDocuments<FolderDoc>(
    ctx.vault,
    folders,
    sql`WHERE deleting_at IS NULL ORDER BY created_at, creation_time, id LIMIT ${MAX_FOLDERS_PER_USER + 1}`
  );
});

export const listFolders = (ctx: VaultReader): Effect.Effect<FolderSummary[]> =>
  Effect.flatMap(readLiveFolders(ctx), (found) =>
    Effect.forEach(
      found.sort(
        (a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
          a.createdAt - b.createdAt
      ),
      (folder) => folderSummary(ctx, folder)
    )
  );

export const getOwnFolder = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  folderId: string
): Effect.fn.Return<FolderDoc | null> {
  const folder = yield* vaultDoc<FolderDoc>(ctx, folders, folderId);
  return folder && folder.deletingAt === undefined ? folder : null;
});

export const requireOwnFolder = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  folderId: string
): Effect.fn.Return<FolderDoc, ReadError> {
  const folder = yield* getOwnFolder(ctx, folderId);
  if (!folder) {
    return yield* Effect.fail(
      new ReadError({
        code: "NOT_FOUND",
        message: FOLDER_ERROR_MESSAGES.NOT_FOUND,
      })
    );
  }
  return folder;
});

export interface FolderRuleRunSummary {
  canUndo: boolean;
  changedCount: number;
  completedAt?: number;
  createdAt: number;
  filedCount: number;
  folderId: string;
  id: string;
  status: RuleRunDoc["status"];
  taggedCount: number;
}

const ruleRunSummary = (
  run: RuleRunDoc,
  now: number
): FolderRuleRunSummary => ({
  id: run.id,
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

const findRuleRun = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "now" | "teakUserId" | "vault">,
  folderId: string,
  runId: string
): Effect.fn.Return<FolderRuleRunSummary | null> {
  const run = yield* vaultDoc<RuleRunDoc>(ctx, folderRuleRuns, runId);
  return run && run.folderId === folderId ? ruleRunSummary(run, ctx.now) : null;
});

export const requireRuleRun = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "now" | "teakUserId" | "vault">,
  folderId: string,
  runId: string
): Effect.fn.Return<FolderRuleRunSummary, ReadError> {
  const run = yield* findRuleRun(ctx, folderId, runId);
  if (!run) {
    return yield* Effect.fail(
      new ReadError({
        code: "NOT_FOUND",
        message: FOLDER_ERROR_MESSAGES.RULE_RUN_NOT_FOUND,
      })
    );
  }
  return run;
});
