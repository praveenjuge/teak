import {
  buildCardObjectKey,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import { urlKey } from "@teak/shared/utils/urlKey";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { causeMessage } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { isCoreConfigured } from "../background/core";
import type { CompletedCardDef } from "../cards/completedCards";
import { cards } from "../vault/schema";
import type { WriteContext } from "../writes/context";

// What the dev seed packs share.

export interface SeedResult {
  cards: number;
  folders?: number;
  status: "already_seeded" | "seeded";
}

export interface SeedOptions {
  /** A server answering `/status/<code>` and `/delay/<s>` (dead-links). */
  origin?: string;
  /** Large packs seed 200 cards a page, from 0 until `already_seeded`. */
  page: number;
}

/** One pack `POST /internal/dev/seed` can seed, found by its name. */
export interface SeedPack {
  description: string;
  name: string;
  seed: (
    bg: BackgroundContext,
    options: SeedOptions
  ) => Effect.Effect<SeedResult, unknown>;
}

/** A Core Worker or vault call a seed makes, failing with what it threw. */
export const seedCall = <T>(run: () => PromiseLike<T>) =>
  Effect.tryPromise({ try: run, catch: (error): unknown => error });

/**
 * Stores a seed's objects through the Core Worker; a failure is logged and
 * stops the rest, and the seeded cards stay.
 */
export const storeSeedObjects = (
  bg: BackgroundContext,
  what: string,
  store: Effect.Effect<void, unknown>
): Effect.Effect<void> =>
  isCoreConfigured(bg.env)
    ? store.pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`[devSeed] Storing the ${what} failed`, {
            error: causeMessage(cause),
          })
        )
      )
    : Effect.logWarning(`[devSeed] No Core Worker: the ${what} aren't stored`);

export const ALREADY_SEEDED: SeedResult = {
  status: "already_seeded",
  cards: 0,
};

export const SCENARIO_MARKER = "teak-scenario";

type CardDoc = Doc<"cards">;

/**
 * `seededCardByUrl`: the vault's card saved from exactly `url`, live or not.
 * Seed markers differ only in their `#fragment`, which the URL key drops, so
 * the key narrows the read and the address decides.
 */
export const seededCardByUrl = (
  ctx: WriteContext,
  url: string
): CardDoc | null => {
  const key = urlKey(url);
  if (!key) {
    return null;
  }
  return (
    ctx.docs
      .decode<CardDoc>(
        cards,
        ctx.docs.select(cards).where(eq(cards.urlKey, key)).values()
      )
      .find((card) => card.url === url) ?? null
  );
};

export const link = (
  url: string,
  extra: Partial<CompletedCardDef> = {}
): CompletedCardDef => ({
  type: "link",
  content: url,
  url,
  runProcessing: true,
  ...extra,
});

export const palette = (
  content: string,
  hexes: string[],
  extra: Partial<CompletedCardDef> = {}
): CompletedCardDef => ({
  type: "palette",
  content,
  colors: hexes.map((hex) => ({ hex })),
  ...extra,
});

/**
 * `buildR2ObjectKey`: a key under the vault owner's card objects, from a
 * write's context or background work's.
 */
export const seedObjectKey = (
  owner: { env: { R2_KEY_PREFIX?: string }; teakUserId: string },
  args: { cardId: string; fileName: string; objectId: string; role: string }
) =>
  buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(owner.env.R2_KEY_PREFIX),
    userId: owner.teakUserId,
    ...args,
  });
