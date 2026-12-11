import { DEFAULT_LOCALE, isSupportedLocale } from "@teak/i18n/locales";
import type { VaultDb } from "../reads/context";
import { deleteMeta, readMeta, writeMeta } from "./meta";

// The account's display language: `vault_meta`'s `locale`, missing until
// someone picks one. A restore keeps it, as it keeps the rest of
// `vault_meta` (backup.ts).

const LOCALE_KEY = "locale";

/** The chosen language, or English. */
export const readLocale = (vault: VaultDb): string => {
  const stored = readMeta(vault, LOCALE_KEY);
  return isSupportedLocale(stored) ? stored : DEFAULT_LOCALE;
};

/** Stores the chosen language. */
export const writeLocale = (vault: VaultDb, locale: string) => {
  writeMeta(vault, LOCALE_KEY, locale);
};

/** Forgets the chosen language: account deletion. */
export const clearLocale = (vault: VaultDb) => {
  deleteMeta(vault, LOCALE_KEY);
};
