import { Effect, Result } from "effect";
import { runRejectingAsThrown } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { isWorkosProductionApi, parseWorkosApiBase } from "../workos/workosApi";
import type { SeedOptions, SeedPack, SeedResult } from "./cards";
import { deadLinksPack } from "./deadLinks";
import { linkTranscriptsPack, pageArchiveMixPack } from "./linkStates";
import { orderingPack } from "./ordering";
import { readerMixPack } from "./readerMix";
import { samplePack } from "./sample";

// The dev seed packs the backend seeds, for local stacks only: a new pack is
// one entry here, its cards in the module beside it.

export const DEV_SEED_PACKS: readonly SeedPack[] = [
  samplePack,
  orderingPack,
  readerMixPack,
  deadLinksPack,
  pageArchiveMixPack,
  linkTranscriptsPack,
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
 * Seeding runs only on a Worker that is clearly local: one signing in
 * against a WorkOS emulator (`WORKOS_API_BASE_URL`, which the deployed
 * Worker never sets), so nothing is seeded against production WorkOS.
 */
export const isLocalDevWorker = (env: {
  WORKOS_API_BASE_URL?: string;
}): boolean => {
  if (!env.WORKOS_API_BASE_URL) {
    return false;
  }
  return Result.try(
    () => !isWorkosProductionApi(parseWorkosApiBase(env.WORKOS_API_BASE_URL))
  ).pipe(Result.getOrElse(() => false));
};

export interface DevSeedInput extends SeedOptions {
  pack: string;
}

/**
 * Seeds one pack into the vault's account, in its vault
 * (`UserVault.runDevSeed`, which checks `isLocalDevWorker` first).
 */
export const devSeed = (
  bg: BackgroundContext,
  { pack: name, ...options }: DevSeedInput
): Effect.Effect<SeedResult, unknown> => {
  const pack = findSeedPack(name);
  return pack
    ? Effect.suspend(() => pack.seed(bg, options)).pipe(
        Effect.withSpan("devSeed", { attributes: { pack: name } })
      )
    : Effect.die(new Error(unknownPackMessage()));
};

/** `devSeed` as a Promise that rejects with what was thrown. */
export const runDevSeed = (
  bg: BackgroundContext,
  input: DevSeedInput
): Promise<SeedResult> => runRejectingAsThrown(devSeed(bg, input));
