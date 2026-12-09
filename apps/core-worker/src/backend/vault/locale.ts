import { DEFAULT_LOCALE, isSupportedLocale } from "@teak/i18n/locales";
import { eq } from "drizzle-orm";
import type { VaultDb } from "../reads/context";
import { vaultMeta } from "./schema";

// The account's display language: `vault_meta`'s `locale`, missing until
// someone picks one. A restore keeps it, as it keeps the rest of
// `vault_meta` (backup.ts).

const LOCALE_KEY = "locale";

/** The chosen language, or English. */
export const readLocale = (vault: VaultDb): string => {
  const stored = vault
    .select({ value: vaultMeta.value })
    .from(vaultMeta)
    .where(eq(vaultMeta.key, LOCALE_KEY))
    .get()?.value;
  return isSupportedLocale(stored) ? stored : DEFAULT_LOCALE;
};

/** Stores the chosen language. */
export const writeLocale = (vault: VaultDb, locale: string) => {
  vault
    .insert(vaultMeta)
    .values({ key: LOCALE_KEY, value: locale })
    .onConflictDoUpdate({ set: { value: locale }, target: vaultMeta.key })
    .run();
};

/** Forgets the chosen language: account deletion. */
export const clearLocale = (vault: VaultDb) => {
  vault.delete(vaultMeta).where(eq(vaultMeta.key, LOCALE_KEY)).run();
};
