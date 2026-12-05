import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  MAX_FOLDER_RULES,
  MAX_FOLDERS_PER_CARD,
} from "@teak/convex/shared/folders";
import { asc, eq } from "drizzle-orm";
import { buildRuleMatcher } from "../../reads/library/rulePreview";
import { cards, folders } from "../../vault/schema";
import { patchCard } from "../cards/cardWrites";
import {
  autoTagsForJoinedFolders,
  readApplication,
} from "../cards/folderMembership";
import type { WriteContext } from "../context";
import { ruleTextFor } from "./rules";

// Filing one card by the folders' auto-file searches (`autoFileCard` and
// `applyAutoFileRulesToCard` in `folder/rules.ts`), as card processing does
// once a card's AI output is in.

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;

/** `activeFilingFolders`: folders whose search files cards now, oldest first. */
const activeFilingFolders = (ctx: WriteContext): FolderDoc[] => {
  const found: FolderDoc[] = [];
  const rows = ctx.docs.decode<FolderDoc>(
    folders,
    ctx.docs
      .select(folders)
      .where(eq(folders.hasRules, true))
      .orderBy(asc(folders.creationTime), asc(folders.id))
      .values()
  );
  for (const folder of rows) {
    if (
      folder.deletingAt === undefined &&
      folder.kind === "manual" &&
      folder.autoFileQuery !== undefined &&
      folder.autoFilePaused !== true
    ) {
      found.push(folder);
    }
    if (found.length >= MAX_FOLDER_RULES) {
      break;
    }
  }
  return found.sort((a, b) => a.createdAt - b.createdAt);
};

export interface AutoFileResult {
  filedFolderIds: string[];
  folderIds?: string[];
  tags?: string[];
}

/**
 * `autoFileCard`: files a card into every folder whose auto-file search it
 * matches, then adds those folders' tags. One pass: tags added here don't
 * file the card anywhere else. A folder the rule filed the card into once is
 * never filled again, so a card taken out by hand stays out. `card` is the
 * card as it will be after the caller's own patch; the caller writes the
 * result with it.
 */
export const autoFileCard = (
  ctx: WriteContext,
  card: CardDoc,
  /** A transcript the caller is writing now, which the card no longer holds. */
  transcript?: string
): AutoFileResult => {
  if (card.isDeleted === true) {
    return { filedFolderIds: [] };
  }
  const filing = activeFilingFolders(ctx);
  if (filing.length === 0) {
    return { filedFolderIds: [] };
  }
  const text = ruleTextFor(ctx, card, transcript);
  const current: string[] = card.folderIds ?? [];
  const next = [...current];
  const filedFolderIds: string[] = [];
  for (const folder of filing) {
    if (next.length >= MAX_FOLDERS_PER_CARD) {
      break;
    }
    if (next.includes(folder._id)) {
      continue;
    }
    if (readApplication(ctx, card._id, folder._id)?.filed === true) {
      continue;
    }
    const matches = buildRuleMatcher(ctx, folder.autoFileQuery ?? "");
    if (!matches?.(card, text)) {
      continue;
    }
    next.push(folder._id);
    filedFolderIds.push(folder._id);
  }
  if (filedFolderIds.length === 0) {
    return { filedFolderIds };
  }
  const { tags } = autoTagsForJoinedFolders(ctx, card, next, current);
  return { filedFolderIds, folderIds: next, ...(tags ? { tags } : {}) };
};

/**
 * `applyAutoFileRulesToCard`: runs the auto-file rules on a card already
 * saved, and writes what they decide.
 */
export const applyAutoFileRulesToCard = (
  ctx: WriteContext,
  cardId: string
): string[] => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || ctx.account.deleting) {
    return [];
  }
  const result = autoFileCard(ctx, card);
  if (!result.folderIds) {
    return [];
  }
  patchCard(ctx, card._id, {
    folderIds: result.folderIds as CardDoc["folderIds"],
    ...(result.tags ? { tags: result.tags } : {}),
    updatedAt: ctx.now,
  });
  return result.filedFolderIds;
};
