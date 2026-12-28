import {
  MAX_FOLDER_RULES,
  MAX_FOLDERS_PER_CARD,
} from "@teak/shared/cards/folders";
import { Effect } from "effect";
import { patchCard } from "../cards/cardWrites";
import {
  autoTagsForJoinedFolders,
  readApplication,
} from "../cards/folderMembership";
import type { Doc } from "../documents/model";
import { cards, folders } from "../vault/schema";
import type { WriteContext } from "../writes/context";
import { buildRuleMatcher } from "./rulePreview";
import { ruleTextFor } from "./rules";

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;

const activeFilingFolders = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<FolderDoc[]> {
  const found: FolderDoc[] = [];
  const rows = yield* ctx.docs.all<FolderDoc>(
    folders,
    ctx.docs.sql`WHERE has_rules = 1 ORDER BY creation_time, id`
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
});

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
export const autoFileCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  transcript?: string
): Effect.fn.Return<AutoFileResult> {
  if (card.isDeleted === true) {
    return { filedFolderIds: [] };
  }
  const filing = yield* activeFilingFolders(ctx);
  if (filing.length === 0) {
    return { filedFolderIds: [] };
  }
  const text = yield* ruleTextFor(ctx, card, transcript);
  const current: string[] = card.folderIds ?? [];
  const next = [...current];
  const filedFolderIds: string[] = [];
  for (const folder of filing) {
    if (next.length >= MAX_FOLDERS_PER_CARD) {
      break;
    }
    if (next.includes(folder.id)) {
      continue;
    }
    if ((yield* readApplication(ctx, card.id, folder.id))?.filed === true) {
      continue;
    }
    const matches = yield* buildRuleMatcher(ctx, folder.autoFileQuery ?? "");
    if (!matches?.(card, text)) {
      continue;
    }
    next.push(folder.id);
    filedFolderIds.push(folder.id);
  }
  if (filedFolderIds.length === 0) {
    return { filedFolderIds };
  }
  const { tags } = yield* autoTagsForJoinedFolders(ctx, card, next, current);
  return { filedFolderIds, folderIds: next, ...(tags ? { tags } : {}) };
});

export const applyAutoFileRulesToCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<string[]> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || ctx.account.deleting) {
    return [];
  }
  const result = yield* autoFileCard(ctx, card);
  if (!result.folderIds) {
    return [];
  }
  yield* patchCard(ctx, card.id, {
    folderIds: result.folderIds as CardDoc["folderIds"],
    ...(result.tags ? { tags: result.tags } : {}),
    updatedAt: ctx.now,
  });
  return result.filedFolderIds;
});
