import { DEFAULT_LOCALE, isSupportedLocale } from "@teak/i18n/locales";
import type { VaultDb } from "../reads/context";
import { deleteMeta, readMeta, writeMeta } from "./meta";

const LOCALE_KEY = "locale";

export const readLocale = (vault: VaultDb): string => {
  const stored = readMeta(vault, LOCALE_KEY);
  return isSupportedLocale(stored) ? stored : DEFAULT_LOCALE;
};

export const writeLocale = (vault: VaultDb, locale: string) => {
  writeMeta(vault, LOCALE_KEY, locale);
};

export const clearLocale = (vault: VaultDb) => {
  deleteMeta(vault, LOCALE_KEY);
};
