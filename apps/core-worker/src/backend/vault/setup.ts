import type { VaultDb } from "../reads/context";
import { addMeta, deleteMeta, readMeta } from "./meta";

// A new account's setup: `vault_meta`'s `setup_started_at` holds when it
// started, from sign-up until its onboarding cards are added
// (src/backend/background/onboarding.ts).

const SETUP_KEY = "setup_started_at";

/** Starts the vault's setup. */
export const startVaultSetup = (vault: VaultDb, now: number) => {
  addMeta(vault, SETUP_KEY, String(now));
};

/** When the setup started, while it waits for its cards. */
export const vaultSetupStartedAt = (vault: VaultDb): number | null => {
  const value = readMeta(vault, SETUP_KEY);
  return value === undefined ? null : Number(value);
};

/** Ends the setup: whether it was still waiting for its cards. */
export const claimVaultSetup = (vault: VaultDb): boolean =>
  deleteMeta(vault, SETUP_KEY);
