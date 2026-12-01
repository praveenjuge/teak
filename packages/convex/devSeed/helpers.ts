import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  type DevScenarioCardDef,
  insertCompletedCards,
} from "../card/defaultCards";
import { urlKey } from "../shared/utils/urlKey";

/**
 * A seed card, optionally made to look like one saved before Shuffle, without
 * a `shuffleKey`.
 */
export interface SeedCardDef extends DevScenarioCardDef {
  legacy?: { noShuffleKey?: true };
}

/** Inserts a pack's cards, counted as on Pro so packs can pass the free cap. */
export const insertSeedCards = async (
  ctx: MutationCtx,
  userId: string,
  cards: readonly SeedCardDef[]
): Promise<Id<"cards">[]> => {
  const ids = await insertCompletedCards(ctx, userId, cards, {
    hasPremium: true,
  });
  for (const [index, { legacy }] of cards.entries()) {
    if (legacy) {
      await ctx.db.patch("cards", ids[index], {
        ...(legacy.noShuffleKey ? { shuffleKey: undefined } : {}),
      });
    }
  }
  return ids;
};

/**
 * The owner's card saved from exactly `url`, live or not. Seed markers differ
 * only in their `#fragment`, which the URL key drops, so the key narrows the
 * read and the address decides.
 */
export const seededCardByUrl = async (
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  url: string
): Promise<Doc<"cards"> | null> => {
  const key = urlKey(url);
  if (!key) {
    return null;
  }
  for await (const card of ctx.db
    .query("cards")
    .withIndex("by_user_urlkey_deleted", (q) =>
      q.eq("userId", userId).eq("urlKey", key)
    )) {
    if (card.url === url) {
      return card;
    }
  }
  return null;
};

export const link = (
  url: string,
  extra: Partial<DevScenarioCardDef> = {}
): DevScenarioCardDef => ({
  type: "link",
  content: url,
  url,
  runProcessing: true,
  ...extra,
});

export const palette = (
  content: string,
  hexes: string[],
  extra: Partial<DevScenarioCardDef> = {}
): DevScenarioCardDef => ({
  type: "palette",
  content,
  colors: hexes.map((hex) => ({ hex })),
  ...extra,
});

export const SCENARIO_MARKER = "teak-scenario";

export const bylineLink = (
  slug: string,
  url: string,
  linkPreview: Record<string, unknown>,
  extra: Partial<DevScenarioCardDef> = {}
): DevScenarioCardDef => {
  const markedUrl = `${url}#${SCENARIO_MARKER}-card-details-${slug}`;
  return {
    type: "link",
    content: markedUrl,
    url: markedUrl,
    tags: ["scenario-card-details"],
    metadataTitle:
      typeof linkPreview.title === "string" ? linkPreview.title : undefined,
    metadata: {
      linkPreview: {
        source: "scenario",
        status: "success",
        fetchedAt: Date.UTC(2026, 9, 1),
        url: markedUrl,
        finalUrl: markedUrl,
        ...linkPreview,
      } as never,
    },
    ...extra,
  };
};
