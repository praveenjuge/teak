import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  FOLDER_ERROR_MESSAGES,
  FOLDER_RULE_RUN_UNDO_MS,
  MAX_FOLDER_AUTO_TAGS,
  MAX_FOLDER_RULES,
  MAX_FOLDERS_PER_CARD,
} from "@teak/convex/shared/folders";
import { parseSearchQuery } from "@teak/convex/shared/search/qualifiers";
import { buildCardSearchText } from "@teak/convex/shared/search/searchText";
import {
  explainInvalidTagName,
  normalizeTagList,
  tagKey,
} from "@teak/convex/shared/tags";
import { and, asc, eq, gt, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { convexId } from "../../reads/appApi";
import {
  type FolderRuleRunSummary,
  requireRuleRun,
} from "../../reads/library/folders";
import {
  buildRuleMatcher,
  normalizeAutoFileQuery,
  type RuleMatcher,
} from "../../reads/library/rulePreview";
import {
  cards,
  cardTextContents,
  folderCards,
  folderRuleApplications,
  folderRuleRunChanges,
  folderRuleRuns,
  folders,
} from "../../vault/schema";
import { patchCard } from "../cards/cardWrites";
import {
  autoTagsForJoinedFolders,
  readApplication,
} from "../cards/folderMembership";
import { refuse, type WriteContext } from "../context";

// A manual folder's rules (`folder/rules.ts`): checking a rule change, the
// run that applies new rules to the library, its undo, and the rule rows a
// folder leaves when it is deleted. Convex runs each batch of a run as its
// own scheduled mutation; here each batch is a follow-up (`ctx.schedule`),
// so a run ends inside the write that started it, with the same batches
// and the same row writes per batch.

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;
type RunDoc = Doc<"folderRuleRuns">;

/** `FOLDER_RULE_BATCH_SIZE`: cards one batch of a run or undo changes. */
export const FOLDER_RULE_BATCH_SIZE = 6;
const FOLDER_RULE_CLEANUP_BATCH_SIZE = 100;
/** `take(10)` in `deleteFolderRuleRows`. */
const FOLDER_RULE_CLEANUP_RUNS = 10;
const MAX_TEXT_ROWS_PER_CARD = 33;

export interface FolderRuleInput {
  autoFileEnabled?: boolean;
  /** null or "" clears the rule. */
  autoFileQuery?: string | null;
  autoTags?: readonly string[];
}

const invalidInput = (message: string) => refuse("INVALID_INPUT", message);

const hasRules = (fields: Pick<FolderDoc, "autoFileQuery" | "autoTags">) =>
  (fields.autoTags?.length ?? 0) > 0 || fields.autoFileQuery !== undefined;

const normalizeAutoTags = (tags: readonly string[]): string[] => {
  for (const tag of tags) {
    const reason = explainInvalidTagName(tag);
    if (reason) {
      throw invalidInput(reason);
    }
  }
  const normalized = normalizeTagList(tags);
  if (normalized.length > MAX_FOLDER_AUTO_TAGS) {
    throw invalidInput(FOLDER_ERROR_MESSAGES.TOO_MANY_AUTO_TAGS);
  }
  return normalized;
};

/** The folders with rules (`by_userId_and_hasRules`), oldest first. */
const ruleFolders = (ctx: WriteContext): FolderDoc[] =>
  ctx.docs.decode<FolderDoc>(
    folders,
    ctx.docs
      .select(folders)
      .where(eq(folders.hasRules, true))
      .orderBy(asc(folders.creationTime), asc(folders.id))
      .values()
  );

/** `assertRuleFolderAvailable`: refuses one more folder with rules. */
export const assertRuleFolderAvailable = (ctx: WriteContext): void => {
  const live = ruleFolders(ctx).filter(
    (folder) => folder.deletingAt === undefined
  );
  if (live.length >= MAX_FOLDER_RULES) {
    throw refuse("RULE_LIMIT", FOLDER_ERROR_MESSAGES.TOO_MANY_RULES);
  }
};

export interface FolderRulePlan {
  patch: Partial<FolderDoc>;
  runFile: boolean;
  runTags: boolean;
}

/**
 * `planFolderRuleChange`: the folder fields a rule change writes, and which
 * parts of the rules a run over the library has to apply. Rules only add, so
 * a run applies new tags and a new or turned-on search, never takes back
 * what an older rule did.
 */
export const planFolderRuleChange = (
  ctx: WriteContext,
  folder: Pick<
    FolderDoc,
    "autoFilePaused" | "autoFileQuery" | "autoTags" | "hasRules" | "kind"
  >,
  input: FolderRuleInput
): FolderRulePlan => {
  const touches =
    input.autoTags !== undefined ||
    input.autoFileQuery !== undefined ||
    input.autoFileEnabled !== undefined;
  if (!touches) {
    return { patch: {}, runFile: false, runTags: false };
  }
  if (folder.kind !== "manual") {
    throw invalidInput(FOLDER_ERROR_MESSAGES.RULES_ON_SMART_FOLDER);
  }
  const next = {
    autoTags: folder.autoTags,
    autoFileQuery: folder.autoFileQuery,
    autoFilePaused: folder.autoFilePaused,
  };
  if (input.autoTags !== undefined) {
    const tags = normalizeAutoTags(input.autoTags);
    next.autoTags = tags.length > 0 ? tags : undefined;
  }
  if (input.autoFileQuery !== undefined) {
    if (input.autoFileQuery === null || !input.autoFileQuery.trim()) {
      next.autoFileQuery = undefined;
      next.autoFilePaused = undefined;
    } else if (
      parseSearchQuery(input.autoFileQuery).canonical !== folder.autoFileQuery
    ) {
      next.autoFileQuery = normalizeAutoFileQuery(ctx, input.autoFileQuery);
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
    assertRuleFolderAvailable(ctx);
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
};

/**
 * `ruleTextFor`: the text a rule's words are checked against, built as the
 * card's search document is, from the card and its stored text rows, or
 * from a transcript the caller is writing now.
 */
export const ruleTextFor = (
  ctx: WriteContext,
  card: CardDoc,
  transcript?: string
): string => {
  const rows = ctx.docs.decode<Doc<"cardTextContents">>(
    cardTextContents,
    ctx.docs
      .select(cardTextContents)
      .where(eq(cardTextContents.cardId, card._id))
      .orderBy(asc(cardTextContents.creationTime), asc(cardTextContents.id))
      .limit(MAX_TEXT_ROWS_PER_CARD)
      .values()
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
};

/**
 * One batch of rows after `cursor`, as `paginate` reads a page. Pages go by
 * ID: what a run does to each card doesn't depend on the order it visits
 * them, and an ID cursor is one index seek where Convex's index order would
 * sort the table again for every batch. The cursor lives only while the
 * run's batches run, inside one write.
 */
const readBatch = <D extends { _id: string }>(
  ctx: WriteContext,
  table: typeof cards | typeof folderCards,
  where: SQL,
  cursor: string | undefined
): { continueCursor: string; isDone: boolean; page: D[] } => {
  const rows = ctx.docs.decode<D>(
    table as SQLiteTable,
    ctx.docs
      .select(table)
      .where(and(where, cursor ? gt(table.id, cursor) : undefined))
      .orderBy(asc(table.id))
      .limit(FOLDER_RULE_BATCH_SIZE + 1)
      .values()
  );
  const page = rows.slice(0, FOLDER_RULE_BATCH_SIZE);
  return {
    page,
    isDone: rows.length <= FOLDER_RULE_BATCH_SIZE,
    continueCursor: page.at(-1)?._id ?? cursor ?? "",
  };
};

/**
 * `startFolderRuleRun`: a pass of the folder's rules over the library,
 * ending any pass still running for it. It first tags the cards already in
 * the folder, then files the cards that match its search.
 */
export const startFolderRuleRun = (
  ctx: WriteContext,
  folder: FolderDoc,
  requested: { runFile: boolean; runTags: boolean }
): string | undefined => {
  let plan = requested;
  if (!(plan.runFile || plan.runTags)) {
    return;
  }
  const { now } = ctx;
  if (folder.ruleRunId) {
    const previous = ctx.docs.get<RunDoc>(folderRuleRuns, folder.ruleRunId);
    if (previous?.status === "running") {
      ctx.docs.patch(folderRuleRuns, previous._id, {
        status: "superseded",
        cursor: undefined,
        updatedAt: now,
        completedAt: now,
      });
      // The run it replaces may not have finished: run whatever it still had
      // to do, with the folder's rules as they are now.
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
  const runId = ctx.docs.insert(folderRuleRuns, {
    userId: folder.userId,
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
  ctx.docs.patch(folders, folder._id, { ruleRunId: runId });
  const fileAfterTags = plan.runFile;
  ctx.schedule(() => runFolderRuleBatch(ctx, runId, fileAfterTags));
  return runId;
};

const recordRunChange = (
  ctx: WriteContext,
  run: RunDoc,
  cardId: string,
  change: { addedTags: string[]; filed: boolean }
) => {
  ctx.docs.insert(folderRuleRunChanges, {
    runId: run._id,
    userId: run.userId,
    cardId,
    ...(change.filed ? { filed: true as const } : {}),
    addedTags: change.addedTags,
  });
};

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

const finishRun = (ctx: WriteContext, run: RunDoc, counts: RunCounts) => {
  ctx.docs.patch(folderRuleRuns, run._id, {
    status: "done",
    cursor: undefined,
    ...addedCounts(run, counts),
    updatedAt: ctx.now,
    completedAt: ctx.now,
  });
};

/** The tag phase: the folder's new tags on the cards already in it. */
const tagFolderCards = (
  ctx: WriteContext,
  run: RunDoc,
  folder: FolderDoc,
  counts: RunCounts
) => {
  const batch = readBatch<Doc<"folderCards">>(
    ctx,
    folderCards,
    eq(folderCards.folderId, folder._id),
    run.cursor
  );
  for (const row of batch.page) {
    if (row.isDeleted === true) {
      continue;
    }
    const card = ctx.docs.get<CardDoc>(cards, row.cardId);
    if (!card || card.isDeleted === true || card.userId !== run.userId) {
      continue;
    }
    // Tag the card as if it joined the folder now.
    const result = autoTagsForJoinedFolders(ctx, card, [folder._id], []);
    const addedTags = result.added.get(folder._id) ?? [];
    if (result.tags && addedTags.length > 0) {
      patchCard(ctx, card._id, { tags: result.tags, updatedAt: ctx.now });
      recordRunChange(ctx, run, card._id, { addedTags, filed: false });
      counts.tagged += 1;
      counts.changed += 1;
    }
  }
  return batch;
};

/** The file phase: the cards the folder's search matches, filed into it. */
const fileMatchingCards = (
  ctx: WriteContext,
  run: RunDoc,
  folder: FolderDoc,
  matches: RuleMatcher,
  counts: RunCounts
) => {
  const batch = readBatch<CardDoc>(
    ctx,
    cards,
    eq(cards.userId, run.userId),
    run.cursor
  );
  for (const card of batch.page) {
    const current: string[] = card.folderIds ?? [];
    if (
      card.isDeleted === true ||
      current.includes(folder._id) ||
      current.length >= MAX_FOLDERS_PER_CARD ||
      !matches(card, ruleTextFor(ctx, card))
    ) {
      continue;
    }
    if (readApplication(ctx, card._id, folder._id)?.filed === true) {
      continue;
    }
    const next = [...current, folder._id];
    const result = autoTagsForJoinedFolders(ctx, card, next, current);
    const addedTags = result.added.get(folder._id) ?? [];
    patchCard(ctx, card._id, {
      folderIds: next as CardDoc["folderIds"],
      ...(result.tags ? { tags: result.tags } : {}),
      updatedAt: ctx.now,
    });
    recordRunChange(ctx, run, card._id, { addedTags, filed: true });
    counts.filed += 1;
    counts.changed += 1;
    if (addedTags.length > 0) {
      counts.tagged += 1;
    }
  }
  return batch;
};

/** `runFolderRuleBatch`: one batch of a run, and the next one scheduled. */
export const runFolderRuleBatch = (
  ctx: WriteContext,
  runId: string,
  fileAfterTags: boolean
): void => {
  const run = ctx.docs.get<RunDoc>(folderRuleRuns, runId);
  if (run?.status !== "running") {
    return;
  }
  const folder = ctx.docs.get<FolderDoc>(folders, run.folderId);
  if (
    !folder ||
    folder.deletingAt !== undefined ||
    folder.ruleRunId !== runId ||
    ctx.account.deleting
  ) {
    ctx.docs.patch(folderRuleRuns, runId, {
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
    batch = tagFolderCards(ctx, run, folder, counts);
    if (batch.isDone && fileAfterTags && folder.autoFileQuery !== undefined) {
      ctx.docs.patch(folderRuleRuns, runId, {
        phase: "file",
        cursor: undefined,
        ...addedCounts(run, counts),
        updatedAt: ctx.now,
      });
      ctx.schedule(() => runFolderRuleBatch(ctx, runId, fileAfterTags));
      return;
    }
  } else {
    const matches =
      folder.autoFileQuery !== undefined && folder.autoFilePaused !== true
        ? buildRuleMatcher(ctx, folder.autoFileQuery)
        : null;
    if (!matches) {
      finishRun(ctx, run, counts);
      return;
    }
    batch = fileMatchingCards(ctx, run, folder, matches, counts);
  }

  if (batch.isDone) {
    finishRun(ctx, run, counts);
    return;
  }
  ctx.docs.patch(folderRuleRuns, runId, {
    cursor: batch.continueCursor,
    ...addedCounts(run, counts),
    updatedAt: ctx.now,
  });
  ctx.schedule(() => runFolderRuleBatch(ctx, runId, fileAfterTags));
};

const runNotFound = () =>
  refuse("NOT_FOUND", FOLDER_ERROR_MESSAGES.RULE_RUN_NOT_FOUND);

/**
 * `undoFolderRuleRunForUser`: takes back what one run did, the folder from
 * the cards it filed if they are still in it and the tags it added if they
 * are still on them. The folder's rules don't change, and the cards count as
 * taken out by hand, so the rules never put them back. Answers the run as
 * it is once the undo has started.
 */
export const undoFolderRuleRun = (
  ctx: WriteContext,
  folderId: string,
  runId: string
): FolderRuleRunSummary => {
  const run = convexId().safeParse(runId).success
    ? ctx.docs.get<RunDoc>(folderRuleRuns, runId)
    : null;
  if (!run || run.userId !== ctx.teakUserId || run.folderId !== folderId) {
    throw runNotFound();
  }
  if (run.status !== "undoing" && run.status !== "undone") {
    // A pass still running stops where it is: the batch sees the new status.
    if (run.status !== "running" && ctx.now >= run.expiresAt) {
      throw refuse("CONFLICT", FOLDER_ERROR_MESSAGES.RULE_RUN_EXPIRED);
    }
    ctx.docs.patch(folderRuleRuns, run._id, {
      status: "undoing",
      phase: "undo",
      cursor: undefined,
      updatedAt: ctx.now,
    });
    ctx.schedule(() => undoFolderRuleBatch(ctx, run._id));
  }
  return requireRuleRun(ctx, folderId, run._id);
};

/** `undoFolderRuleBatch`: one batch of an undo, and the next one scheduled. */
export const undoFolderRuleBatch = (ctx: WriteContext, runId: string): void => {
  const run = ctx.docs.get<RunDoc>(folderRuleRuns, runId);
  if (run?.status !== "undoing" || ctx.account.deleting) {
    return;
  }
  const changes = ctx.docs.decode<Doc<"folderRuleRunChanges">>(
    folderRuleRunChanges,
    ctx.docs
      .select(folderRuleRunChanges)
      .where(eq(folderRuleRunChanges.runId, runId))
      .orderBy(
        asc(folderRuleRunChanges.creationTime),
        asc(folderRuleRunChanges.id)
      )
      .limit(FOLDER_RULE_BATCH_SIZE)
      .values()
  );
  for (const change of changes) {
    ctx.docs.delete(folderRuleRunChanges, change._id);
    const card = ctx.docs.get<CardDoc>(cards, change.cardId);
    if (!card || card.userId !== run.userId) {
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
      patchCard(ctx, card._id, {
        ...(tagsChanged ? { tags: tags.length > 0 ? tags : undefined } : {}),
        ...(foldersChanged
          ? { folderIds: folderIds.length > 0 ? folderIds : undefined }
          : {}),
        updatedAt: ctx.now,
      });
    }
  }
  if (changes.length < FOLDER_RULE_BATCH_SIZE) {
    ctx.docs.patch(folderRuleRuns, runId, {
      status: "undone",
      updatedAt: ctx.now,
      completedAt: ctx.now,
    });
    return;
  }
  // Cleanup keeps an undo that wrote within the hour.
  ctx.docs.patch(folderRuleRuns, runId, { updatedAt: ctx.now });
  ctx.schedule(() => undoFolderRuleBatch(ctx, runId));
};

/**
 * `deleteFolderRuleRows`: a folder's rule records, a batch at a time. True
 * when none are left.
 */
export const deleteFolderRuleRows = (
  ctx: WriteContext,
  folderId: string
): boolean => {
  const applications = ctx.docs.decode<Doc<"folderRuleApplications">>(
    folderRuleApplications,
    ctx.docs
      .select(folderRuleApplications)
      .where(eq(folderRuleApplications.folderId, folderId))
      .orderBy(
        asc(folderRuleApplications.creationTime),
        asc(folderRuleApplications.id)
      )
      .limit(FOLDER_RULE_CLEANUP_BATCH_SIZE)
      .values()
  );
  for (const row of applications) {
    ctx.docs.delete(folderRuleApplications, row._id);
  }
  if (applications.length === FOLDER_RULE_CLEANUP_BATCH_SIZE) {
    return false;
  }
  const runs = ctx.docs.decode<RunDoc>(
    folderRuleRuns,
    ctx.docs
      .select(folderRuleRuns)
      .where(eq(folderRuleRuns.folderId, folderId))
      .orderBy(
        asc(folderRuleRuns.createdAt),
        asc(folderRuleRuns.creationTime),
        asc(folderRuleRuns.id)
      )
      .limit(FOLDER_RULE_CLEANUP_RUNS)
      .values()
  );
  for (const run of runs) {
    const changes = ctx.docs.decode<Doc<"folderRuleRunChanges">>(
      folderRuleRunChanges,
      ctx.docs
        .select(folderRuleRunChanges)
        .where(eq(folderRuleRunChanges.runId, run._id))
        .orderBy(
          asc(folderRuleRunChanges.creationTime),
          asc(folderRuleRunChanges.id)
        )
        .limit(FOLDER_RULE_CLEANUP_BATCH_SIZE)
        .values()
    );
    for (const change of changes) {
      ctx.docs.delete(folderRuleRunChanges, change._id);
    }
    if (changes.length === FOLDER_RULE_CLEANUP_BATCH_SIZE) {
      return false;
    }
    ctx.docs.delete(folderRuleRuns, run._id);
  }
  return runs.length < FOLDER_RULE_CLEANUP_RUNS;
};
