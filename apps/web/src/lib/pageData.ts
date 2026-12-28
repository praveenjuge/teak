import {
  type PartialMessages,
  PSEUDO_LOCALE,
  SUPPORTED_LOCALES,
} from "@teak/shared/i18n";
import { Option, Predicate, Schema } from "effect";
import type { Rendered } from "effect/ui/html/HtmlServer";
import type { DehydratedEntry } from "@/lib/appStore/store";

/**
 * What the server leaves in a page for the browser to start from, beside its
 * HTML: each a JSON script, named by its id.
 */

const Entry = Schema.declare(
  (value: unknown): value is DehydratedEntry =>
    Predicate.isObject(value) &&
    Array.isArray(value.queryKey) &&
    Predicate.isNumber(value.updatedAt)
);
type RenderedState = Rendered<unknown>["state"];
const State = Schema.declare((value: unknown): value is RenderedState =>
  Predicate.isObject(value)
);

/** What the server knows of the person it renders a page for. */
export const AppSession = Schema.Struct({
  /**
   * Covers the page's first reads; `lib/accessToken.ts` renews it. The page
   * carries it apart (`readToken`), and one the browser kept has none.
   */
  accessToken: Schema.String,
  locale: Schema.Literals([...SUPPORTED_LOCALES, PSEUDO_LOCALE]),
  /**
   * The language's messages, left out for English: the app's code already
   * holds those (`englishMessages`), so the page doesn't carry ~80 KB of
   * them twice.
   */
  messages: Schema.optionalKey(
    Schema.declare((value: unknown): value is PartialMessages =>
      Predicate.isObject(value)
    )
  ),
  sessionId: Schema.String,
  sidebar: Schema.Struct({
    defaultOpen: Schema.Boolean,
    defaultWidth: Schema.Number,
  }),
  /** The person's WorkOS user id. */
  userId: Schema.String,
});
export type AppSession = typeof AppSession.Type;

export const PageData = Schema.Struct({
  entries: Schema.Array(Entry),
  /** The screen's answers follow in the same response (`ScreenData`). */
  pending: Schema.Boolean,
  session: AppSession,
});
export type PageData = typeof PageData.Type;

/** The screen's answers, streamed after the page. */
export const ScreenData = Schema.Struct({
  entries: Schema.Array(Entry),
  state: State,
});
export type ScreenData = typeof ScreenData.Type;

/** What a script of the page says, if it is there yet. */
const reader = <A>(id: string, schema: Schema.Codec<A, unknown>) => {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema));
  return (from: Document = document) =>
    Option.getOrUndefined(decode(from.getElementById(id)?.textContent));
};
export const readPage = reader("page", PageData);
export const readShell = reader("state", State);
export const readScreen = reader("screen", ScreenData);
/** The page's access token, or none in a page the browser kept. */
export const readToken = reader("token", Schema.String);
