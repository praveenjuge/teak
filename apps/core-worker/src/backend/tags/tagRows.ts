import type { Doc } from "@teak/api/appApi/model";
import { tagKey } from "@teak/shared/tags";
import { Effect } from "effect";
import { writeMeta } from "../vault/meta";
import { cardSearchTags } from "../vault/schema";
import type { WriteContext } from "../writes/context";

type CardDoc = Doc<"cards">;
type TagDoc = Doc<"cardSearchTags">;

export const TAGS_CHANGED_KEY = "tags_changed_at";

const wantedTags = (card: CardDoc) => {
  const wanted = new Map<string, string | undefined>();
  for (const tag of card.tags ?? []) {
    const key = tagKey(tag);
    if (key && !wanted.has(key)) {
      wanted.set(key, tag.trim());
    }
  }
  for (const tag of card.aiTags ?? []) {
    const key = tagKey(tag);
    if (key && !wanted.has(key)) {
      wanted.set(key, undefined);
    }
  }
  return wanted;
};

const rowFieldsOf = (card: CardDoc) => ({
  isDeleted: card.isDeleted === true ? (true as const) : undefined,
  type: card.type,
  isFavorited: card.isFavorited === true ? (true as const) : undefined,
  isArchived: card.isArchived === true ? (true as const) : undefined,
  cardCreatedAt: card.createdAt,
  cardSavedAt: card.savedAt,
  sourceUpdatedAt: card.updatedAt,
});

export const markTagsChanged = Effect.fnUntraced(function* (ctx: WriteContext) {
  yield* writeMeta(ctx.vault, TAGS_CHANGED_KEY, String(ctx.now));
});

export const syncCardTagRows = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  card: CardDoc | null
) {
  const { sql } = ctx.docs;
  const existing = yield* ctx.docs.all<TagDoc>(
    cardSearchTags,
    sql`WHERE card_id = ${cardId} ORDER BY creation_time`
  );
  const wanted = card ? wantedTags(card) : new Map<string, undefined>();
  const fields = card ? rowFieldsOf(card) : null;
  let changed = false;
  const kept = new Set<string>();
  for (const row of existing) {
    // A suggested tag someone keeps is a new row, so it counts as added now
    // (`recentTags`); so is one that goes back to being only Teak's.
    const changedOwner = Boolean(row.label) !== Boolean(wanted.get(row.tag));
    if (!(fields && wanted.has(row.tag)) || kept.has(row.tag) || changedOwner) {
      yield* ctx.docs.delete(cardSearchTags, row._id);
      changed = true;
      continue;
    }
    kept.add(row.tag);
    const label = wanted.get(row.tag);
    const patch: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(fields)) {
      if (field !== "sourceUpdatedAt" && row[field as keyof TagDoc] !== value) {
        patch[field] = value;
      }
    }
    if (label !== undefined && label !== row.label) {
      patch.label = label;
    }
    if (Object.keys(patch).length > 0) {
      patch.sourceUpdatedAt = fields.sourceUpdatedAt;
      yield* ctx.docs.patch(cardSearchTags, row._id, patch);
      changed = true;
    }
  }
  if (fields) {
    for (const [tag, label] of wanted) {
      if (!kept.has(tag)) {
        yield* ctx.docs.insert(cardSearchTags, {
          cardId,
          tag,
          ...fields,
          label,
        });
        changed = true;
      }
    }
  }
  if (changed) {
    yield* markTagsChanged(ctx);
  }
});
