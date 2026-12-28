import {
  FOLDER_ERROR_MESSAGES,
  MAX_FOLDERS_PER_CARD,
} from "@teak/shared/cards/folders";
import { MAX_CARD_TAGS, tagKey } from "@teak/shared/cards/tags";
import { Effect } from "effect";
import type { Doc } from "../documents/model";
import type { ReadError } from "../reads/appApi";
import { isDocumentId } from "../reads/appApi";
import { cards, folderRuleApplications, folders } from "../vault/schema";
import { refuse, type WriteContext } from "../writes/context";
import { patchCard } from "./cardWrites";

// Which folders a card is in, as card writes change it: a bulk folder action
// and PATCH /v1/cards' `folderIds` (`folder/membership.ts`,
// `folder/lookup.ts`). A rule folder the card joins adds its auto-tags
// (`autoTagsForJoinedFolders` in `folder/rules.ts`). The folder's own
// writes and its rule runs are in src/backend/folders.

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;

export const folderNotFound = () =>
  refuse("NOT_FOUND", FOLDER_ERROR_MESSAGES.NOT_FOUND);

export const smartFolderMembership = () =>
  refuse("SMART_FOLDER", FOLDER_ERROR_MESSAGES.SMART_FOLDER_MEMBERSHIP);

const folderLimit = () =>
  refuse("FOLDER_LIMIT", FOLDER_ERROR_MESSAGES.TOO_MANY_FOLDERS_ON_CARD);

export const requireFolderForUser = Effect.fnUntraced(function* (
  ctx: WriteContext,
  id: string
): Effect.fn.Return<FolderDoc, ReadError> {
  const folder = isDocumentId(id)
    ? yield* ctx.docs.get<FolderDoc>(folders, id)
    : null;
  if (!folder || folder.deletingAt !== undefined) {
    return yield* Effect.fail(folderNotFound());
  }
  return folder;
});

export const onlyAddsToTarget = (fromFolder: FolderDoc | undefined) =>
  fromFolder?.kind === "smart";

const requireOwnedCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<CardDoc, ReadError> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.isDeleted === true) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Card not found"));
  }
  return card;
});

export const readApplication = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  folderId: string
) {
  const rows = yield* ctx.docs.all<Doc<"folderRuleApplications">>(
    folderRuleApplications,
    ctx.docs
      .sql`WHERE card_id = ${cardId} AND folder_id = ${folderId} ORDER BY creation_time LIMIT 2`
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  return rows[0] ?? null;
});

const recordApplication = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  folderId: string,
  existing: Doc<"folderRuleApplications"> | null,
  tagKeys: readonly string[]
) {
  const keys = Array.from(new Set([...(existing?.tagKeys ?? []), ...tagKeys]));
  if (existing) {
    if (existing.filed === true && keys.length === existing.tagKeys.length) {
      return;
    }
    yield* ctx.docs.patch(folderRuleApplications, existing.id, {
      filed: true,
      tagKeys: keys,
    });
    return;
  }
  yield* ctx.docs.insert(folderRuleApplications, {
    cardId: card.id,
    folderId,
    filed: true,
    tagKeys: keys,
  });
});

/**
 * `autoTagsForJoinedFolders`: the auto-tags of each rule folder the card
 * joins, and the tags each folder added. A tag a rule gave the card once is
 * never added again, so taking it off by hand sticks.
 */
export const autoTagsForJoinedFolders = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  nextFolderIds: readonly string[],
  previousFolderIds: readonly string[] = card.folderIds ?? []
): Effect.fn.Return<{ added: Map<string, string[]>; tags?: string[] }> {
  const added = new Map<string, string[]>();
  const joined = nextFolderIds.filter((id) => !previousFolderIds.includes(id));
  if (joined.length === 0 || card.isDeleted === true) {
    return { added };
  }
  const tags = [...(card.tags ?? [])];
  const keys = new Set(tags.map(tagKey));
  for (const folderId of joined) {
    const folder = yield* ctx.docs.get<FolderDoc>(folders, folderId);
    if (folder?.hasRules !== true || folder.deletingAt !== undefined) {
      continue;
    }
    const existing = yield* readApplication(ctx, card.id, folderId);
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
    yield* recordApplication(ctx, card, folderId, existing, applied);
    if (addedHere.length > 0) {
      added.set(folderId, addedHere);
    }
  }
  return added.size > 0 ? { added, tags } : { added };
});

const sameFolders = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

const writeCardFolders = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  next: string[]
) {
  if (sameFolders(card.folderIds ?? [], next)) {
    return false;
  }
  if (next.length > MAX_FOLDERS_PER_CARD) {
    return yield* Effect.fail(folderLimit());
  }
  const { tags } = yield* autoTagsForJoinedFolders(ctx, card, next);
  return yield* patchCard(ctx, card.id, {
    folderIds: next.length > 0 ? (next as CardDoc["folderIds"]) : undefined,
    ...(tags ? { tags } : {}),
    updatedAt: ctx.now,
  });
});

const foldersBeingDeleted = (ctx: WriteContext, folderIds: readonly string[]) =>
  Effect.filter(
    folderIds,
    Effect.fnUntraced(function* (id) {
      return (
        (yield* ctx.docs.get<FolderDoc>(folders, id))?.deletingAt !== undefined
      );
    })
  );

export const setCardFolders = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  folderIds: readonly string[]
): Effect.fn.Return<string[], ReadError> {
  const card = yield* requireOwnedCard(ctx, cardId);
  const next: string[] = [];
  for (const id of folderIds) {
    const folder = yield* requireFolderForUser(ctx, id);
    if (folder.kind === "smart") {
      return yield* Effect.fail(smartFolderMembership());
    }
    if (!next.includes(folder.id)) {
      next.push(folder.id);
    }
  }
  for (const id of yield* foldersBeingDeleted(ctx, card.folderIds ?? [])) {
    if (!next.includes(id)) {
      next.push(id);
    }
  }
  if (next.length > MAX_FOLDERS_PER_CARD) {
    return yield* Effect.fail(folderLimit());
  }
  yield* writeCardFolders(ctx, card, next);
  return next;
});

export type FolderMembershipAction = "add" | "remove" | "move";

export const applyFolderMembership = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    action: FolderMembershipAction;
    cardId: string;
    folderId: string;
    fromFolderId?: string;
  }
) {
  const card = yield* requireOwnedCard(ctx, args.cardId);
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
        : yield* foldersBeingDeleted(ctx, current);
      next = kept.includes(args.folderId) ? kept : [...kept, args.folderId];
      break;
    }
    default:
      return yield* Effect.die(
        new Error(`Unsupported folder action: ${args.action satisfies never}`)
      );
  }
  yield* writeCardFolders(ctx, card, next);
});
