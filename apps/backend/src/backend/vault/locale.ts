import { DEFAULT_LOCALE, isSupportedLocale } from "@teak/shared/i18n/locales";
import { Effect } from "effect";
import type { VaultDb } from "../reads/context";
import { deleteMeta, readMeta, writeMeta } from "./meta";

const LOCALE_KEY = "locale";

export const readLocale = Effect.fnUntraced(function* (
  vault: VaultDb
): Effect.fn.Return<string> {
  const stored = yield* readMeta(vault, LOCALE_KEY);
  return isSupportedLocale(stored) ? stored : DEFAULT_LOCALE;
});

export const writeLocale = Effect.fnUntraced(function* (
  vault: VaultDb,
  locale: string
) {
  yield* writeMeta(vault, LOCALE_KEY, locale);
});

export const clearLocale = Effect.fnUntraced(function* (vault: VaultDb) {
  yield* deleteMeta(vault, LOCALE_KEY);
});
