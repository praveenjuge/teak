import type { NamespaceKeys, NestedKeyOf } from "use-intl/core";
import { createTranslator } from "./createTranslator";
import { htmlLang, type UiLocale } from "./locales";
import {
  englishMessages,
  type Messages,
  type PartialMessages,
} from "./messages";

export type TeakNamespace = NamespaceKeys<Messages, NestedKeyOf<Messages>>;

// A message is ICU text, or, in the builds of the web app and the MCP card
// view, icu-minify's compiled form (an array;
// apps/web/scripts/precompileMessagesPlugin.ts,
// apps/backend/mcp-app/messagesPlugin.mts).
type Message = string | readonly unknown[];

interface Catalog {
  [key: string]: Message | Catalog;
}

const isMessage = (value: unknown): value is Message =>
  typeof value === "string" || Array.isArray(value);

// Words the fallback lacks stay: the web app's English loads in parts
// (apps/web/src/lib/settingsEnglish.ts), a translation all at once.
const fillFrom = (fallback: Catalog, catalog: Catalog): Catalog => ({
  ...catalog,
  ...Object.fromEntries(
    Object.entries(fallback).map(([key, value]) => {
      const own = catalog[key];
      if (isMessage(value)) {
        return [key, isMessage(own) ? own : value];
      }
      return [key, fillFrom(value, own && !isMessage(own) ? own : {})];
    })
  ),
});

export const withEnglishFallback = (
  messages: PartialMessages | Messages
): Messages =>
  messages === englishMessages
    ? englishMessages
    : (fillFrom(englishMessages, messages as Catalog) as Messages);

const reportError = (error: Error) => {
  if (process.env.NODE_ENV !== "production") {
    console.error(error);
  }
};

export const createTeakTranslator = <const N extends TeakNamespace = never>(
  locale: UiLocale,
  messages: Messages,
  namespace?: N
) =>
  createTranslator<Messages, N>({
    locale: htmlLang(locale),
    messages,
    namespace,
    onError: reportError,
  });

export type TeakTranslator<N extends TeakNamespace = never> = ReturnType<
  typeof createTeakTranslator<N>
>;
