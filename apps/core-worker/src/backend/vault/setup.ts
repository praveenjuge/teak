import { eq } from "drizzle-orm";
import type { VaultDb } from "../reads/context";
import { vaultMeta } from "./schema";

// A new account's setup: `vault_meta`'s `setup_started_at` holds when it
// started, from sign-up until its onboarding cards are added
// (src/backend/background/onboarding.ts).

const SETUP_KEY = "setup_started_at";

/** Starts the vault's setup. */
export const startVaultSetup = (vault: VaultDb, now: number) => {
  vault
    .insert(vaultMeta)
    .values({ key: SETUP_KEY, value: String(now) })
    .onConflictDoNothing()
    .run();
};

/** When the setup started, while it waits for its cards. */
export const vaultSetupStartedAt = (vault: VaultDb): number | null => {
  const row = vault
    .select({ value: vaultMeta.value })
    .from(vaultMeta)
    .where(eq(vaultMeta.key, SETUP_KEY))
    .get();
  return row ? Number(row.value) : null;
};

/** Ends the setup: whether it was still waiting for its cards. */
export const claimVaultSetup = (vault: VaultDb): boolean =>
  vault.delete(vaultMeta).where(eq(vaultMeta.key, SETUP_KEY)).returning().all()
    .length > 0;
