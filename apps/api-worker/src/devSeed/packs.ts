import {
  isWorkosProductionApi,
  parseWorkosApiBase,
} from "@teak/convex/shared/workosApi";
import type { BackgroundContext } from "../background/context";
import { servesAllWrites } from "../writeAccess";
import type { SeedOptions, SeedPack, SeedResult } from "./cards";
import { deadLinksPack } from "./deadLinks";
import { orderingPack } from "./ordering";
import { readerMixPack } from "./readerMix";
import { samplePack } from "./sample";

// The dev seed packs teak-api seeds (Convex's `devSeed:seed` and
// `devSeed:seedScenario`), for local stacks only: a new pack is one entry
// here, its cards in the module beside it.

export const DEV_SEED_PACKS: readonly SeedPack[] = [
  samplePack,
  orderingPack,
  readerMixPack,
  deadLinksPack,
];

export const findSeedPack = (name: string): SeedPack | undefined =>
  DEV_SEED_PACKS.find((pack) => pack.name === name);

export const unknownPackMessage = () =>
  [
    "Unknown pack. Packs:",
    ...DEV_SEED_PACKS.map(
      ({ name, description }) => `  ${name}: ${description}`
    ),
  ].join("\n");

/**
 * Seeding runs only on a Worker that is clearly local: one taking every
 * account's writes (`TEAK_API_SERVES_WRITES`, which the deployed Worker
 * never sets) and signing in against a WorkOS emulator, as Convex's seeds
 * refuse a deployment on production WorkOS.
 */
export const isLocalDevWorker = (env: {
  TEAK_API_SERVES_WRITES?: string;
  WORKOS_API_BASE_URL?: string;
}): boolean => {
  if (!(servesAllWrites(env) && env.WORKOS_API_BASE_URL)) {
    return false;
  }
  try {
    return !isWorkosProductionApi(parseWorkosApiBase(env.WORKOS_API_BASE_URL));
  } catch {
    return false;
  }
};

export interface DevSeedInput extends SeedOptions {
  pack: string;
}

/**
 * Seeds one pack into the vault's account, in its vault
 * (`UserVault.runDevSeed`, which checks `isLocalDevWorker` first).
 */
export const runDevSeed = (
  bg: BackgroundContext,
  { pack: name, ...options }: DevSeedInput
): Promise<SeedResult> => {
  const pack = findSeedPack(name);
  if (!pack) {
    throw new Error(unknownPackMessage());
  }
  return pack.seed(bg, options);
};
