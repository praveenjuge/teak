import type { VaultDb } from "../reads/context";
import { addMeta, deleteMeta, readMeta } from "./meta";

const SETUP_KEY = "setup_started_at";

export const startVaultSetup = (vault: VaultDb, now: number) => {
  addMeta(vault, SETUP_KEY, String(now));
};

export const vaultSetupStartedAt = (vault: VaultDb): number | null => {
  const value = readMeta(vault, SETUP_KEY);
  return value === undefined ? null : Number(value);
};

export const claimVaultSetup = (vault: VaultDb): boolean =>
  deleteMeta(vault, SETUP_KEY);
