import { Effect } from "effect";
import type { VaultDb } from "../reads/context";
import { addMeta, deleteMeta, readMeta } from "./meta";

const SETUP_KEY = "setup_started_at";

export const startVaultSetup = Effect.fnUntraced(function* (
  vault: VaultDb,
  now: number
) {
  yield* addMeta(vault, SETUP_KEY, String(now));
});

export const vaultSetupStartedAt = Effect.fnUntraced(function* (
  vault: VaultDb
): Effect.fn.Return<number | null> {
  const value = yield* readMeta(vault, SETUP_KEY);
  return value === undefined ? null : Number(value);
});

export const claimVaultSetup = (vault: VaultDb): Effect.Effect<boolean> =>
  deleteMeta(vault, SETUP_KEY);
