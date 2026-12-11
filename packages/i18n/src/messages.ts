import { Effect } from "effect";
import en from "../messages/en.json";
import { type Locale, PSEUDO_LOCALE, type UiLocale } from "./locales";

export type Messages = typeof en;

export type PartialMessages = DeepPartial<Messages>;

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends string ? T[K] : DeepPartial<T[K]>;
};

export const englishMessages: Messages = en;

interface CatalogModule {
  default: PartialMessages;
}

// One chunk per language, so English readers never download the others.
const catalogLoaders: Record<
  Exclude<Locale, "en">,
  () => Promise<CatalogModule>
> = {
  de: () => import("../messages/de.json"),
  es: () => import("../messages/es.json"),
  fr: () => import("../messages/fr.json"),
  ja: () => import("../messages/ja.json"),
  ko: () => import("../messages/ko.json"),
  "pt-BR": () => import("../messages/pt-BR.json"),
  "zh-Hans": () => import("../messages/zh-Hans.json"),
};

/**
 * The catalog for a UI locale. A language's catalog may lack a key while a
 * change is in review; English fills it in at render time.
 */
export const messagesFor = (
  locale: UiLocale
): Effect.Effect<PartialMessages> => {
  if (locale === "en") {
    return Effect.succeed(englishMessages);
  }
  if (locale === PSEUDO_LOCALE) {
    return Effect.promise(() => import("./pseudo")).pipe(
      Effect.map(({ pseudoLocalizeMessages }) =>
        pseudoLocalizeMessages(englishMessages)
      )
    );
  }
  return Effect.promise(catalogLoaders[locale]).pipe(
    Effect.map((module) => module.default)
  );
};

/** `messagesFor`, for React code that awaits it. */
export const loadMessages = (locale: UiLocale): Promise<PartialMessages> =>
  Effect.runPromise(messagesFor(locale));
