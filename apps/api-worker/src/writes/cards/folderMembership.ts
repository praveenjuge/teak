import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  FOLDER_ERROR_MESSAGES,
  MAX_FOLDERS_PER_CARD,
} from "@teak/convex/shared/folders";
import { MAX_CARD_TAGS, tagKey } from "@teak/convex/shared/tags";
import { and, asc, eq } from "drizzle-orm";
import { convexId } from "../../reads/appApi";
import { cards, folderRuleApplications, folders } from "../../vault/schema";
import { refuse, type WriteContext } from "../context";
import { patchCard } from "./cardWrites";

// Which folders a card is in, as card writes change it: a bulk folder action
// and PATCH /v1/cards' `folderIds` (`folder/membership.ts`,
// `folder/lookup.ts`). A rule folder the card joins adds its auto-tags
// (`autoTagsForJoinedFolders` in `folder/rules.ts`). The folder's own
// writes and its rule runs are in src/writes/folders.

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;

export const folderNotFound = () =>
  refuse("NOT_FOUND", FOLDER_ERROR_MESSAGES.NOT_FOUND);

export const smartFolderMembership = () =>
  refuse("SMART_FOLDER", FOLDER_ERROR_MESSAGES.SMART_FOLDER_MEMBERSHIP);

const folderLimit = () =>
  refuse("FOLDER_LIMIT", FOLDER_ERROR_MESSAGES.TOO_MANY_FOLDERS_ON_CARD);

/** `requireFolderForUser`: the caller's folder, not being deleted. */
export const requireFolderForUser = (
  ctx: WriteContext,
  id: string
): FolderDoc => {
  const folder = convexId().safeParse(id).success
    ? ctx.docs.get<FolderDoc>(folders, id)
    : null;
  if (
    !folder ||
    folder.userId !== ctx.teakUserId ||
    folder.deletingAt !== undefined
  ) {
    throw folderNotFound();
  }
  return folder;
};

export const onlyAddsToTarget = (fromFolder: FolderDoc | undefined) =>
  fromFolder?.kind === "smart";

const requireOwnedCard = (ctx: WriteContext, cardId: string): CardDoc => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.userId !== ctx.teakUserId || card.isDeleted === true) {
    throw refuse("NOT_FOUND", "Card not found");
  }
  return card;
};

/** The rule record for a card and folder (`by_cardId_and_folderId`). */
export const readApplication = (
  ctx: WriteContext,
  cardId: string,
  folderId: string
) => {
  const rows = ctx.docs.decode<Doc<"folderRuleApplications">>(
    folderRuleApplications,
    ctx.docs
      .select(folderRuleApplications)
      .where(
        and(
          eq(folderRuleApplications.cardId, cardId),
          eq(folderRuleApplications.folderId, folderId)
        )
      )
      .orderBy(asc(folderRuleApplications.creationTime))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

const recordApplication = (
  ctx: WriteContext,
  card: CardDoc,
  folderId: string,
  existing: Doc<"folderRuleApplications"> | null,
  tagKeys: readonly string[]
) => {
  const keys = Array.from(new Set([...(existing?.tagKeys ?? []), ...tagKeys]));
  if (existing) {
    if (existing.filed === true && keys.length === existing.tagKeys.length) {
      return;
    }
    ctx.docs.patch(folderRuleApplications, existing._id, {
      filed: true,
      tagKeys: keys,
    });
    return;
  }
  ctx.docs.insert(folderRuleApplications, {
    userId: card.userId,
    cardId: card._id,
    folderId,
    filed: true,
    tagKeys: keys,
  });
};

/**
 * `autoTagsForJoinedFolders`: the auto-tags of each rule folder the card
 * joins, and the tags each folder added. A tag a rule gave the card once is
 * never added again, so taking it off by hand sticks.
 */
export const autoTagsForJoinedFolders = (
  ctx: WriteContext,
  card: CardDoc,
  nextFolderIds: readonly string[],
  previousFolderIds: readonly string[] = card.folderIds ?? []
): { added: Map<string, string[]>; tags?: string[] } => {
  const added = new Map<string, string[]>();
  const joined = nextFolderIds.filter((id) => !previousFolderIds.includes(id));
  if (joined.length === 0 || card.isDeleted === true) {
    return { added };
  }
  const tags = [...(card.tags ?? [])];
  const keys = new Set(tags.map(tagKey));
  for (const folderId of joined) {
    const folder = ctx.docs.get<FolderDoc>(folders, folderId);
    if (
      folder?.hasRules !== true ||
      folder.userId !== card.userId ||
      folder.deletingAt !== undefined
    ) {
      continue;
    }
    const existing = readApplication(ctx, card._id, folderId);
    const done = new Set(existing?.tagKeys ?? []);
    const applied: string[] = [];
    const addedHere: string[] = [];
    for (const tag of folder.autoTags ?? []) {
      const key = tagKey(tag);
      if (done.has(key)) {
        continue;
      }
      if (keys.has(key)) {
        applied.push(key);
        continue;
      }
      if (tags.length >= MAX_CARD_TAGS) {
        break;
      }
      tags.push(tag);
      keys.add(key);
      applied.push(key);
      addedHere.push(tag);
    }
    recordApplication(ctx, card, folderId, existing, applied);
    if (addedHere.length > 0) {
      added.set(folderId, addedHere);
    }
  }
  return added.size > 0 ? { added, tags } : { added };
};

const sameFolders = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

const writeCardFolders = (ctx: WriteContext, card: CardDoc, next: string[]) => {
  if (sameFolders(card.folderIds ?? [], next)) {
    return false;
  }
  if (next.length > MAX_FOLDERS_PER_CARD) {
    throw folderLimit();
  }
  const { tags } = autoTagsForJoinedFolders(ctx, card, next);
  return patchCard(ctx, card._id, {
    folderIds: next.length > 0 ? (next as CardDoc["folderIds"]) : undefined,
    ...(tags ? { tags } : {}),
    updatedAt: ctx.now,
  });
};

const foldersBeingDeleted = (ctx: WriteContext, folderIds: readonly string[]) =>
  folderIds.filter(
    (id) => ctx.docs.get<FolderDoc>(folders, id)?.deletingAt !== undefined
  );

/** `setCardFoldersForUser`: the card's folders become `folderIds`. */
export const setCardFolders = (
  ctx: WriteContext,
  cardId: string,
  folderIds: readonly string[]
): string[] => {
  const card = requireOwnedCard(ctx, cardId);
  const next: string[] = [];
  for (const id of folderIds) {
    const folder = requireFolderForUser(ctx, id);
    if (folder.kind === "smart") {
      throw smartFolderMembership();
    }
    if (!next.includes(folder._id)) {
      next.push(folder._id);
    }
  }
  for (const id of foldersBeingDeleted(ctx, card.folderIds ?? [])) {
    if (!next.includes(id)) {
      next.push(id);
    }
  }
  if (next.length > MAX_FOLDERS_PER_CARD) {
    throw folderLimit();
  }
  writeCardFolders(ctx, card, next);
  return next;
};

export type FolderMembershipAction = "add" | "remove" | "move";

/** `applyFolderMembership`: one card into, out of, or over to a folder. */
export const applyFolderMembership = (
  ctx: WriteContext,
  args: {
    action: FolderMembershipAction;
    cardId: string;
    folderId: string;
    fromFolderId?: string;
  }
) => {
  const card = requireOwnedCard(ctx, args.cardId);
  const current = card.folderIds ?? [];
  let next: string[];
  switch (args.action) {
    case "add":
      next = current.includes(args.folderId as never)
        ? [...current]
        : [...current, args.folderId];
      break;
    case "remove":
      next = current.filter((id) => id !== args.folderId);
      break;
    case "move": {
      const kept = args.fromFolderId
        ? current.filter((id) => id !== args.fromFolderId)
        : foldersBeingDeleted(ctx, current);
      next = kept.includes(args.folderId) ? kept : [...kept, args.folderId];
      break;
    }
    default:
      throw new Error(
        `Unsupported folder action: ${args.action satisfies never}`
      );
  }
  writeCardFolders(ctx, card, next);
};
