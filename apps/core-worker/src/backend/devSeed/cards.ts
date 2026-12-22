import type { Doc } from "@teak/api/appApi/model";
import {
  buildCardObjectKey,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Effect } from "effect";
import { causeMessage } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { isCoreConfigured } from "../background/core";
import type { CompletedCardDef } from "../cards/completedCards";
import { cards } from "../vault/schema";
import type { WriteContext } from "../writes/context";

export interface SeedResult {
  cards: number;
  folders?: number;
  status: "already_seeded" | "seeded";
}

export interface SeedOptions {
  origin?: string;
  /** Large packs seed 200 cards a page, from 0 until `already_seeded`. */
  page: number;
}

export interface SeedPack {
  description: string;
  name: string;
  seed: (
    bg: BackgroundContext,
    options: SeedOptions
  ) => Effect.Effect<SeedResult, unknown>;
}

export const seedCall = <T>(run: () => PromiseLike<T>) =>
  Effect.tryPromise({ try: run, catch: (error): unknown => error });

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

export const seededCardByUrl = Effect.fnUntraced(function* (
  ctx: WriteContext,
  url: string
): Effect.fn.Return<CardDoc | null> {
  const key = urlKey(url);
  if (!key) {
    return null;
  }
  return (
    (yield* ctx.docs.all<CardDoc>(
      cards,
      ctx.docs.sql`WHERE url_key = ${key}`
    )).find((card) => card.url === url) ?? null
  );
});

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

export const seedObjectKey = (
  owner: { env: { R2_KEY_PREFIX?: string }; teakUserId: string },
  args: { cardId: string; fileName: string; objectId: string; role: string }
) =>
  buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(owner.env.R2_KEY_PREFIX),
    userId: owner.teakUserId,
    ...args,
  });
