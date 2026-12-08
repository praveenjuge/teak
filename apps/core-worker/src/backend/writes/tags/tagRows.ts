import type { Doc } from "@teak/shared/model";
import { tagKey } from "@teak/shared/tags";
import { asc, eq } from "drizzle-orm";
import { cardSearchTags, vaultMeta } from "../../vault/schema";
import type { WriteContext } from "../context";

// A card's tag rows (`cardSearchTags`): one per tag on the card, its own or
// AI's, with the card fields tag filters read. They are written with the
// card, in its write, and the tag list counts them (src/backend/reads/
// library/tags.ts). A row keeps the casing its tag was typed in (`label`);
// an AI tag has none.

type CardDoc = Doc<"cards">;
type TagDoc = Doc<"cardSearchTags">;

/** The `vault_meta` key that holds when any tag row last changed. */
export const TAGS_CHANGED_KEY = "tags_changed_at";

/** Each tag key on the card, with the casing it was first typed in. */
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
  userId: card.userId,
  isDeleted: card.isDeleted === true ? (true as const) : undefined,
  type: card.type,
  isFavorited: card.isFavorited === true ? (true as const) : undefined,
  isArchived: card.isArchived === true ? (true as const) : undefined,
  cardCreatedAt: card.createdAt,
  cardSavedAt: card.savedAt,
  sourceUpdatedAt: card.updatedAt,
});

/** Records that the tag list changed, for its `computedAt`. */
export const markTagsChanged = (ctx: WriteContext) => {
  ctx.vault
    .insert(vaultMeta)
    .values({ key: TAGS_CHANGED_KEY, value: String(ctx.now) })
    .onConflictDoUpdate({
      set: { value: String(ctx.now) },
      target: vaultMeta.key,
    })
    .run();
};

/**
 * Brings the card's tag rows in step with the card as it is now, or takes
 * them away with a card that is gone.
 */
export const syncCardTagRows = (
  ctx: WriteContext,
  cardId: string,
  card: CardDoc | null
) => {
  const existing = ctx.docs.decode<TagDoc>(
    cardSearchTags,
    ctx.docs
      .select(cardSearchTags)
      .where(eq(cardSearchTags.cardId, cardId))
      .orderBy(asc(cardSearchTags.creationTime))
      .values()
  );
  const wanted = card ? wantedTags(card) : new Map<string, undefined>();
  const fields = card ? rowFieldsOf(card) : null;
  let changed = false;
  const kept = new Set<string>();
  for (const row of existing) {
    if (!(fields && wanted.has(row.tag)) || kept.has(row.tag)) {
      ctx.docs.delete(cardSearchTags, row._id);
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
    // A row moves only with its tag's card fields or casing, not each edit.
    if (Object.keys(patch).length > 0) {
      patch.sourceUpdatedAt = fields.sourceUpdatedAt;
      ctx.docs.patch(cardSearchTags, row._id, patch);
      changed = true;
    }
  }
  if (fields) {
    for (const [tag, label] of wanted) {
      if (!kept.has(tag)) {
        ctx.docs.insert(cardSearchTags, { cardId, tag, ...fields, label });
        changed = true;
      }
    }
  }
  if (changed) {
    markTagsChanged(ctx);
  }
};
