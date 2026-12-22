import type { Doc } from "@teak/api/appApi/model";
import {
  FOLDER_ERROR_MESSAGES,
  FOLDER_RULE_RUN_UNDO_MS,
  MAX_FOLDER_AUTO_TAGS,
  MAX_FOLDER_RULES,
  MAX_FOLDERS_PER_CARD,
} from "@teak/shared/folders";
import { parseSearchQuery } from "@teak/shared/search/qualifiers";
import { buildCardSearchText } from "@teak/shared/search/searchText";
import {
  explainInvalidTagName,
  normalizeTagList,
  tagKey,
  typedTagName,
} from "@teak/shared/tags";
import { Effect } from "effect";
import { patchCard } from "../cards/cardWrites";
import {
  autoTagsForJoinedFolders,
  readApplication,
} from "../cards/folderMembership";
import type { ReadError } from "../reads/appApi";
import { isDocumentId } from "../reads/appApi";
import {
  cards,
  cardTextContents,
  folderCards,
  folderRuleApplications,
  folderRuleRunChanges,
  folderRuleRuns,
  folders,
} from "../vault/schema";
import { refuse, type WriteContext } from "../writes/context";
import { type FolderRuleRunSummary, requireRuleRun } from "./queries";
import {
  buildRuleMatcher,
  normalizeAutoFileQuery,
  type RuleMatcher,
} from "./rulePreview";

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;
type RunDoc = Doc<"folderRuleRuns">;

export const FOLDER_RULE_BATCH_SIZE = 6;
const FOLDER_RULE_CLEANUP_BATCH_SIZE = 100;
const FOLDER_RULE_CLEANUP_RUNS = 10;
const MAX_TEXT_ROWS_PER_CARD = 33;

export interface FolderRuleInput {
  autoFileEnabled?: boolean;
  autoFileQuery?: string | null;
  autoTags?: readonly string[];
}

const invalidInput = (message: string) => refuse("INVALID_INPUT", message);

const hasRules = (fields: Pick<FolderDoc, "autoFileQuery" | "autoTags">) =>
  (fields.autoTags?.length ?? 0) > 0 || fields.autoFileQuery !== undefined;

/** Saved auto-tags stay as written, `#` and all; new ones lose leading `#`s. */
const normalizeAutoTags = Effect.fnUntraced(function* (
  tags: readonly string[],
  saved: readonly string[] = []
): Effect.fn.Return<string[], ReadError> {
  const savedKeys = new Set(saved.map(tagKey));
  for (const tag of tags) {
    // The name storage keeps (`normalizeTagList`), checked before it's saved.
    const name = savedKeys.has(tagKey(tag)) ? tag.trim() : typedTagName(tag);
    const reason = explainInvalidTagName(name);
    if (reason) {
      return yield* Effect.fail(invalidInput(reason));
    }
  }
  const normalized = normalizeTagList(tags, saved);
  if (normalized.length > MAX_FOLDER_AUTO_TAGS) {
    return yield* Effect.fail(
      invalidInput(FOLDER_ERROR_MESSAGES.TOO_MANY_AUTO_TAGS)
    );
  }
  return normalized;
});

const ruleFolders = (ctx: WriteContext): Effect.Effect<FolderDoc[]> =>
  ctx.docs.all<FolderDoc>(
    folders,
    ctx.docs.sql`WHERE has_rules = 1 ORDER BY creation_time, id`
  );

export const assertRuleFolderAvailable = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<void, ReadError> {
  const live = (yield* ruleFolders(ctx)).filter(
    (folder) => folder.deletingAt === undefined
  );
  if (live.length >= MAX_FOLDER_RULES) {
    return yield* Effect.fail(
      refuse("RULE_LIMIT", FOLDER_ERROR_MESSAGES.TOO_MANY_RULES)
    );
  }
});

export interface FolderRulePlan {
  patch: Partial<FolderDoc>;
  runFile: boolean;
  runTags: boolean;
}

export const planFolderRuleChange = Effect.fnUntraced(function* (
  ctx: WriteContext,
  folder: Pick<
    FolderDoc,
    "autoFilePaused" | "autoFileQuery" | "autoTags" | "hasRules" | "kind"
  >,
  input: FolderRuleInput
): Effect.fn.Return<FolderRulePlan, ReadError> {
  const touches =
    input.autoTags !== undefined ||
    input.autoFileQuery !== undefined ||
    input.autoFileEnabled !== undefined;
  if (!touches) {
    return { patch: {}, runFile: false, runTags: false };
  }
  if (folder.kind !== "manual") {
    return yield* Effect.fail(
      invalidInput(FOLDER_ERROR_MESSAGES.RULES_ON_SMART_FOLDER)
    );
  }
  const next = {
    autoTags: folder.autoTags,
    autoFileQuery: folder.autoFileQuery,
    autoFilePaused: folder.autoFilePaused,
  };
  if (input.autoTags !== undefined) {
    const tags = yield* normalizeAutoTags(input.autoTags, folder.autoTags);
    next.autoTags = tags.length > 0 ? tags : undefined;
  }
  if (input.autoFileQuery !== undefined) {
    if (input.autoFileQuery === null || !input.autoFileQuery.trim()) {
      next.autoFileQuery = undefined;
      next.autoFilePaused = undefined;
    } else if (
      parseSearchQuery(input.autoFileQuery).canonical !== folder.autoFileQuery
    ) {
      next.autoFileQuery = yield* normalizeAutoFileQuery(
        ctx,
        input.autoFileQuery
      );
    }
  }
  if (input.autoFileEnabled !== undefined && next.autoFileQuery !== undefined) {
    next.autoFilePaused = input.autoFileEnabled ? undefined : true;
  }

  const patch: Partial<FolderDoc> = {};
  const sameTags =
    (next.autoTags ?? []).join("\u0000") ===
    (folder.autoTags ?? []).join("\u0000");
  if (!sameTags) {
    patch.autoTags = next.autoTags;
  }
  if (next.autoFileQuery !== folder.autoFileQuery) {
    patch.autoFileQuery = next.autoFileQuery;
  }
  if (next.autoFilePaused !== folder.autoFilePaused) {
    patch.autoFilePaused = next.autoFilePaused;
  }
  if (Object.keys(patch).length === 0) {
    return { patch, runFile: false, runTags: false };
  }
  const nextHasRules = hasRules(next);
  if (nextHasRules && folder.hasRules !== true) {
    yield* assertRuleFolderAvailable(ctx);
  }
  if (nextHasRules !== (folder.hasRules === true)) {
    patch.hasRules = nextHasRules ? true : undefined;
  }
  const oldTagKeys = new Set((folder.autoTags ?? []).map(tagKey));
  const runTags = (next.autoTags ?? []).some(
    (tag) => !oldTagKeys.has(tagKey(tag))
  );
  const wasFiling =
    folder.autoFileQuery !== undefined && folder.autoFilePaused !== true;
  const isFiling =
    next.autoFileQuery !== undefined && next.autoFilePaused !== true;
  const runFile =
    isFiling && (!wasFiling || next.autoFileQuery !== folder.autoFileQuery);
  return { patch, runFile, runTags };
});

export const ruleTextFor = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  transcript?: string
): Effect.fn.Return<string> {
  const rows = yield* ctx.docs.all<Doc<"cardTextContents">>(
    cardTextContents,
    ctx.docs
      .sql`WHERE card_id = ${card._id} ORDER BY creation_time, id LIMIT ${MAX_TEXT_ROWS_PER_CARD}`
  );
  const extracted = rows
    .filter((row) => row.kind === "document" || row.kind === "article")
    .map((row) => row.text);
  const parts = rows
    .filter((row) => row.kind === "transcript")
    .sort((left, right) => (left.part ?? 0) - (right.part ?? 0));
  return buildCardSearchText(
    card,
    extracted.length > 0 ? extracted.join("\n") : undefined,
    transcript ??
      (card.aiTranscriptCharCount !== undefined && parts.length > 0
        ? parts.map((row) => row.text).join("")
        : undefined)
  );
});

const readBatch = Effect.fnUntraced(function* <D extends { _id: string }>(
  ctx: WriteContext,
  table: typeof cards | typeof folderCards,
  folderId: string | undefined,
  cursor: string | undefined
): Effect.fn.Return<{ continueCursor: string; isDone: boolean; page: D[] }> {
  const { sql } = ctx.docs;
  const clauses = [
    ...(folderId === undefined ? [] : [sql`folder_id = ${folderId}`]),
    ...(cursor ? [sql`id > ${cursor}`] : []),
  ];
  const rows = yield* ctx.docs.all<D>(
    table,
    sql`${clauses.length > 0 ? sql`WHERE ${sql.and(clauses)}` : sql``} ORDER BY id LIMIT ${FOLDER_RULE_BATCH_SIZE + 1}`
  );
  const page = rows.slice(0, FOLDER_RULE_BATCH_SIZE);
  return {
    page,
    isDone: rows.length <= FOLDER_RULE_BATCH_SIZE,
    continueCursor: page.at(-1)?._id ?? cursor ?? "",
  };
});

export const startFolderRuleRun = Effect.fnUntraced(function* (
  ctx: WriteContext,
  folder: FolderDoc,
  requested: { runFile: boolean; runTags: boolean }
): Effect.fn.Return<string | undefined> {
  let plan = requested;
  if (!(plan.runFile || plan.runTags)) {
    return;
  }
  const { now } = ctx;
  if (folder.ruleRunId) {
    const previous = yield* ctx.docs.get<RunDoc>(
      folderRuleRuns,
      folder.ruleRunId
    );
    if (previous?.status === "running") {
      yield* ctx.docs.patch(folderRuleRuns, previous._id, {
        status: "superseded",
        cursor: undefined,
        updatedAt: now,
        completedAt: now,
      });
      plan = {
        runTags:
          plan.runTags ||
          (previous.phase === "tag" && (folder.autoTags?.length ?? 0) > 0),
        runFile:
          plan.runFile ||
          (folder.autoFileQuery !== undefined &&
            folder.autoFilePaused !== true),
      };
    }
  }
  const runId = yield* ctx.docs.insert(folderRuleRuns, {
    folderId: folder._id,
    status: "running",
    phase: plan.runTags ? "tag" : "file",
    filedCount: 0,
    taggedCount: 0,
    changedCount: 0,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + FOLDER_RULE_RUN_UNDO_MS,
  });
  yield* ctx.docs.patch(folders, folder._id, { ruleRunId: runId });
  const fileAfterTags = plan.runFile;
  yield* ctx.schedule(runFolderRuleBatch(ctx, runId, fileAfterTags));
  return runId;
});

const recordRunChange = Effect.fnUntraced(function* (
  ctx: WriteContext,
  run: RunDoc,
  cardId: string,
  change: { addedTags: string[]; filed: boolean }
) {
  yield* ctx.docs.insert(folderRuleRunChanges, {
    runId: run._id,
    cardId,
    ...(change.filed ? { filed: true as const } : {}),
    addedTags: change.addedTags,
  });
});

interface RunCounts {
  changed: number;
  filed: number;
  tagged: number;
}

const addedCounts = (run: RunDoc, counts: RunCounts) => ({
  filedCount: run.filedCount + counts.filed,
  taggedCount: run.taggedCount + counts.tagged,
  changedCount: (run.changedCount ?? 0) + counts.changed,
});

const finishRun = Effect.fnUntraced(function* (
  ctx: WriteContext,
  run: RunDoc,
  counts: RunCounts
) {
  yield* ctx.docs.patch(folderRuleRuns, run._id, {
    status: "done",
    cursor: undefined,
    ...addedCounts(run, counts),
    updatedAt: ctx.now,
    completedAt: ctx.now,
  });
});

const tagFolderCards = Effect.fnUntraced(function* (
  ctx: WriteContext,
  run: RunDoc,
  folder: FolderDoc,
  counts: RunCounts
) {
  const batch = yield* readBatch<Doc<"folderCards">>(
    ctx,
    folderCards,
    folder._id,
    run.cursor
  );
  for (const row of batch.page) {
    if (row.isDeleted === true) {
      continue;
    }
    const card = yield* ctx.docs.get<CardDoc>(cards, row.cardId);
    if (!card || card.isDeleted === true) {
      continue;
    }
    const result = yield* autoTagsForJoinedFolders(ctx, card, [folder._id], []);
    const addedTags = result.added.get(folder._id) ?? [];
    if (result.tags && addedTags.length > 0) {
      yield* patchCard(ctx, card._id, {
        tags: result.tags,
        updatedAt: ctx.now,
      });
      yield* recordRunChange(ctx, run, card._id, { addedTags, filed: false });
      counts.tagged += 1;
      counts.changed += 1;
    }
  }
  return batch;
});

const fileMatchingCards = Effect.fnUntraced(function* (
  ctx: WriteContext,
  run: RunDoc,
  folder: FolderDoc,
  matches: RuleMatcher,
  counts: RunCounts
) {
  const batch = yield* readBatch<CardDoc>(ctx, cards, undefined, run.cursor);
  for (const card of batch.page) {
    const current: string[] = card.folderIds ?? [];
    if (
      card.isDeleted === true ||
      current.includes(folder._id) ||
      current.length >= MAX_FOLDERS_PER_CARD ||
      !matches(card, yield* ruleTextFor(ctx, card))
    ) {
      continue;
    }
    if ((yield* readApplication(ctx, card._id, folder._id))?.filed === true) {
      continue;
    }
    const next = [...current, folder._id];
    const result = yield* autoTagsForJoinedFolders(ctx, card, next, current);
    const addedTags = result.added.get(folder._id) ?? [];
    yield* patchCard(ctx, card._id, {
      folderIds: next as CardDoc["folderIds"],
      ...(result.tags ? { tags: result.tags } : {}),
      updatedAt: ctx.now,
    });
    yield* recordRunChange(ctx, run, card._id, { addedTags, filed: true });
    counts.filed += 1;
    counts.changed += 1;
    if (addedTags.length > 0) {
      counts.tagged += 1;
    }
  }
  return batch;
});

export const runFolderRuleBatch = Effect.fnUntraced(function* (
  ctx: WriteContext,
  runId: string,
  fileAfterTags: boolean
): Effect.fn.Return<void> {
  const run = yield* ctx.docs.get<RunDoc>(folderRuleRuns, runId);
  if (run?.status !== "running") {
    return;
  }
  const folder = yield* ctx.docs.get<FolderDoc>(folders, run.folderId);
  if (
    !folder ||
    folder.deletingAt !== undefined ||
    folder.ruleRunId !== runId ||
    ctx.account.deleting
  ) {
    yield* ctx.docs.patch(folderRuleRuns, runId, {
      status: "superseded",
      cursor: undefined,
      updatedAt: ctx.now,
      completedAt: ctx.now,
    });
    return;
  }
  const counts: RunCounts = { changed: 0, filed: 0, tagged: 0 };
  let batch: { continueCursor: string; isDone: boolean };
  if (run.phase === "tag") {
    batch = yield* tagFolderCards(ctx, run, folder, counts);
    if (batch.isDone && fileAfterTags && folder.autoFileQuery !== undefined) {
      yield* ctx.docs.patch(folderRuleRuns, runId, {
        phase: "file",
        cursor: undefined,
        ...addedCounts(run, counts),
        updatedAt: ctx.now,
      });
      yield* ctx.schedule(runFolderRuleBatch(ctx, runId, fileAfterTags));
      return;
    }
  } else {
    const matches =
      folder.autoFileQuery !== undefined && folder.autoFilePaused !== true
        ? yield* buildRuleMatcher(ctx, folder.autoFileQuery)
        : null;
    if (!matches) {
      yield* finishRun(ctx, run, counts);
      return;
    }
    batch = yield* fileMatchingCards(ctx, run, folder, matches, counts);
  }

  if (batch.isDone) {
    yield* finishRun(ctx, run, counts);
    return;
  }
  yield* ctx.docs.patch(folderRuleRuns, runId, {
    cursor: batch.continueCursor,
    ...addedCounts(run, counts),
    updatedAt: ctx.now,
  });
  yield* ctx.schedule(runFolderRuleBatch(ctx, runId, fileAfterTags));
});

const runNotFound = () =>
  refuse("NOT_FOUND", FOLDER_ERROR_MESSAGES.RULE_RUN_NOT_FOUND);

export const undoFolderRuleRun = Effect.fnUntraced(function* (
  ctx: WriteContext,
  folderId: string,
  runId: string
): Effect.fn.Return<FolderRuleRunSummary, ReadError> {
  const run = isDocumentId(runId)
    ? yield* ctx.docs.get<RunDoc>(folderRuleRuns, runId)
    : null;
  if (!run || run.folderId !== folderId) {
    return yield* Effect.fail(runNotFound());
  }
  if (run.status !== "undoing" && run.status !== "undone") {
    if (run.status !== "running" && ctx.now >= run.expiresAt) {
      return yield* Effect.fail(
        refuse("CONFLICT", FOLDER_ERROR_MESSAGES.RULE_RUN_EXPIRED)
      );
    }
    yield* ctx.docs.patch(folderRuleRuns, run._id, {
      status: "undoing",
      phase: "undo",
      cursor: undefined,
      updatedAt: ctx.now,
    });
    yield* ctx.schedule(undoFolderRuleBatch(ctx, run._id));
  }
  return yield* requireRuleRun(ctx, folderId, run._id);
});

export const undoFolderRuleBatch = Effect.fnUntraced(function* (
  ctx: WriteContext,
  runId: string
): Effect.fn.Return<void> {
  const run = yield* ctx.docs.get<RunDoc>(folderRuleRuns, runId);
  if (run?.status !== "undoing" || ctx.account.deleting) {
    return;
  }
  const changes = yield* ctx.docs.all<Doc<"folderRuleRunChanges">>(
    folderRuleRunChanges,
    ctx.docs
      .sql`WHERE run_id = ${runId} ORDER BY creation_time, id LIMIT ${FOLDER_RULE_BATCH_SIZE}`
  );
  for (const change of changes) {
    yield* ctx.docs.delete(folderRuleRunChanges, change._id);
    const card = yield* ctx.docs.get<CardDoc>(cards, change.cardId);
    if (!card) {
      continue;
    }
    const removeKeys = new Set(change.addedTags.map(tagKey));
    const tags = (card.tags ?? []).filter(
      (tag) => !removeKeys.has(tagKey(tag))
    );
    const folderIds = change.filed
      ? (card.folderIds ?? []).filter((id) => id !== run.folderId)
      : (card.folderIds ?? []);
    const tagsChanged = tags.length !== (card.tags ?? []).length;
    const foldersChanged = folderIds.length !== (card.folderIds ?? []).length;
    if (tagsChanged || foldersChanged) {
      yield* patchCard(ctx, card._id, {
        ...(tagsChanged ? { tags: tags.length > 0 ? tags : undefined } : {}),
        ...(foldersChanged
          ? { folderIds: folderIds.length > 0 ? folderIds : undefined }
          : {}),
        updatedAt: ctx.now,
      });
    }
  }
  if (changes.length < FOLDER_RULE_BATCH_SIZE) {
    yield* ctx.docs.patch(folderRuleRuns, runId, {
      status: "undone",
      updatedAt: ctx.now,
      completedAt: ctx.now,
    });
    return;
  }
  yield* ctx.docs.patch(folderRuleRuns, runId, { updatedAt: ctx.now });
  yield* ctx.schedule(undoFolderRuleBatch(ctx, runId));
});

export const deleteFolderRuleRows = Effect.fnUntraced(function* (
  ctx: WriteContext,
  folderId: string
): Effect.fn.Return<boolean> {
  const applications = yield* ctx.docs.all<Doc<"folderRuleApplications">>(
    folderRuleApplications,
    ctx.docs
      .sql`WHERE folder_id = ${folderId} ORDER BY creation_time, id LIMIT ${FOLDER_RULE_CLEANUP_BATCH_SIZE}`
  );
  for (const row of applications) {
    yield* ctx.docs.delete(folderRuleApplications, row._id);
  }
  if (applications.length === FOLDER_RULE_CLEANUP_BATCH_SIZE) {
    return false;
  }
  const runs = yield* ctx.docs.all<RunDoc>(
    folderRuleRuns,
    ctx.docs
      .sql`WHERE folder_id = ${folderId} ORDER BY created_at, creation_time, id LIMIT ${FOLDER_RULE_CLEANUP_RUNS}`
  );
  for (const run of runs) {
    const changes = yield* ctx.docs.all<Doc<"folderRuleRunChanges">>(
      folderRuleRunChanges,
      ctx.docs
        .sql`WHERE run_id = ${run._id} ORDER BY creation_time, id LIMIT ${FOLDER_RULE_CLEANUP_BATCH_SIZE}`
    );
    for (const change of changes) {
      yield* ctx.docs.delete(folderRuleRunChanges, change._id);
    }
    if (changes.length === FOLDER_RULE_CLEANUP_BATCH_SIZE) {
      return false;
    }
    yield* ctx.docs.delete(folderRuleRuns, run._id);
  }
  return runs.length < FOLDER_RULE_CLEANUP_RUNS;
});
