import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type MessageKey,
  makeTranslator,
  type TranslatorShape,
  withFallback,
} from "@teak/i18n/format";
import {
  DEFAULT_LOCALE,
  htmlLang,
  isSupportedLocale,
  type Locale,
  SUPPORTED_LOCALES,
} from "@teak/i18n/locales";
import de from "@teak/i18n/messages/cli/de.json";
import en from "@teak/i18n/messages/cli/en.json";
import es from "@teak/i18n/messages/cli/es.json";
import fr from "@teak/i18n/messages/cli/fr.json";
import ja from "@teak/i18n/messages/cli/ja.json";
import ko from "@teak/i18n/messages/cli/ko.json";
import ptBR from "@teak/i18n/messages/cli/pt-BR.json";
import zhHans from "@teak/i18n/messages/cli/zh-Hans.json";
import { Effect } from "effect";
import { configDir } from "./configDir";
import { isAgent, isCI } from "./mode";

// The CLI's text in the person's language. `--json` output and what scripts
// parse (ids, tab-separated `plain` rows) stay as they are; everything a
// person reads comes from `packages/i18n/messages/cli/<locale>.json`.

export type CliMessages = typeof en;
export type CliKey = MessageKey<CliMessages>;

const CATALOGS: Record<Locale, unknown> = {
  de,
  en,
  es,
  fr,
  ja,
  ko,
  "pt-BR": ptBR,
  "zh-Hans": zhHans,
};

/** `de_DE.UTF-8`, `pt_BR`, `zh_CN` or `zh-Hans` as a Teak language. */
export const localeFromPosix = (value: string | undefined): Locale | null => {
  const tag = value?.split(/[.@]/)[0]?.replace("_", "-");
  if (!tag || tag === "C" || tag === "POSIX") {
    return null;
  }
  if (isSupportedLocale(tag)) {
    return tag;
  }
  const [language = "", region = ""] = tag.split("-");
  if (language === "zh" && !["TW", "HK", "MO", "Hant"].includes(region)) {
    return "zh-Hans";
  }
  if (language === "pt") {
    return "pt-BR";
  }
  return SUPPORTED_LOCALES.find((locale) => locale === language) ?? null;
};

const accountLanguagePath = () => path.join(configDir(), "language");

const savedAccountLanguage = (): Locale | null => {
  const saved = Effect.runSync(
    Effect.try(() => readFileSync(accountLanguagePath(), "utf8").trim()).pipe(
      Effect.orElseSucceed(() => "")
    )
  );
  return isSupportedLocale(saved) ? saved : null;
};

/**
 * Remembers the language chosen in Teak's Settings, which the CLI learns
 * from the account (`teak whoami`, signing in), for the next run.
 */
export const rememberAccountLanguage = (locale: string | null | undefined) =>
  Effect.try(() => {
    if (isSupportedLocale(locale) && locale !== savedAccountLanguage()) {
      writeFileSync(accountLanguagePath(), `${locale}\n`, { mode: 0o600 });
    }
  }).pipe(Effect.ignore);

/**
 * Agents, CI and tests read English, the words they are written against,
 * whatever the machine's language.
 */
const unattended = (env: Record<string, string | undefined>) =>
  env.NODE_ENV === "test" ||
  isAgent({ env, stderrTTY: false, stdinTTY: false, stdoutTTY: false }) ||
  isCI({ env, stderrTTY: false, stdinTTY: false, stdoutTTY: false });

/**
 * English for `--json` (its messages and errors are what scripts parse),
 * then `TEAK_LANG`, then English for agents, CI and tests, then the
 * account's language from the last time the CLI saw it, then the system's
 * (`LC_ALL`, `LC_MESSAGES`, `LANG`), then English.
 */
export const cliLocale = (
  env = process.env,
  argv: readonly string[] = process.argv
): Locale =>
  (argv.includes("--json") ? DEFAULT_LOCALE : null) ??
  localeFromPosix(env.TEAK_LANG) ??
  (unattended(env) ? DEFAULT_LOCALE : null) ??
  savedAccountLanguage() ??
  localeFromPosix(env.LC_ALL) ??
  localeFromPosix(env.LC_MESSAGES) ??
  localeFromPosix(env.LANG) ??
  DEFAULT_LOCALE;

export const cliTranslator = (locale: Locale): TranslatorShape<CliMessages> =>
  makeTranslator(locale, withFallback(en, CATALOGS[locale]));

let shared: TranslatorShape<CliMessages> | undefined;

/**
 * Text for what is built before any Effect runs (command and flag help):
 * one translator per run, in `cliLocale()`.
 */
export const text = (
  key: CliKey,
  values?: Parameters<TranslatorShape<CliMessages>["t"]>[1]
): string => {
  shared ??= cliTranslator(cliLocale());
  return shared.t(key, values);
};

/** A time as the run's language writes it (the system's way in English). */
export const dateTimeText = (ms: number): string => {
  const locale = cliLocale();
  return new Date(ms).toLocaleString(
    locale === DEFAULT_LOCALE ? undefined : htmlLang(locale)
  );
};
