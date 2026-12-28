import {
  isSupportedLocale,
  loadMessages,
  PSEUDO_LOCALE,
  type UiLocale,
} from "@teak/shared/i18n";
import { Data, Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { dataOf } from "./appStore/store";
import { queryAtom } from "./appStore/ui";
import {
  allowPseudoLocale,
  PSEUDO_LOCALE_PARAM,
  writeLocaleCookie,
} from "./locale";
import { localeAtom } from "./localeAtom";
import { setPostHogPersonProperties } from "./posthog-client";
import { accountQueries } from "./queries/account";
import { locationAtom } from "./routerAtom";
import { forgetKeptPages } from "./share/forgetPages";

class MessagesUnavailable extends Data.TaggedError("MessagesUnavailable")<{
  readonly cause: unknown;
}> {}

const speak = (locale: UiLocale) =>
  Effect.gen(function* () {
    // The pseudo language is made from English, so all of it comes first.
    if (locale === PSEUDO_LOCALE) {
      yield* Effect.tryPromise({
        try: () => import("./settingsEnglish"),
        catch: (cause) => new MessagesUnavailable({ cause }),
      });
    }
    const messages = yield* Effect.tryPromise({
      try: () => loadMessages(locale),
      catch: (cause) => new MessagesUnavailable({ cause }),
    });
    yield* Atom.set(localeAtom, { locale, messages });
    return messages;
  });

/** Shows the app in a language, and keeps it for the next page load. */
export const showLanguage = (locale: UiLocale) =>
  speak(locale).pipe(
    Effect.tap(() => Effect.sync(() => writeLocaleCookie(locale))),
    Effect.tap(() => forgetKeptPages)
  );

/** `?__locale=` shows the pseudo language, outside production. */
export const followPseudoLanguage = Atom.toStream(locationAtom).pipe(
  Stream.map(({ search }) => search[PSEUDO_LOCALE_PARAM]),
  Stream.changes,
  Stream.filter((asked) => allowPseudoLocale && asked === PSEUDO_LOCALE),
  Stream.runForEach(() => Effect.ignore(showLanguage(PSEUDO_LOCALE))),
  Effect.forkScoped
);

/**
 * Keeps this browser on the account's language. The account is the source of
 * truth; the cookie only lets the server render the right language first.
 * It acts when the account's value first loads or changes (another tab or
 * device), so it never undoes a switch whose save is still in flight.
 */
export const followAccountLanguage = Atom.toStream(
  queryAtom(accountQueries.me())
).pipe(
  Stream.map((me) => dataOf(me)?.locale),
  Stream.filter(isSupportedLocale),
  Stream.changes,
  Stream.runForEach((locale) =>
    Effect.gen(function* () {
      setPostHogPersonProperties({ locale });
      const now = yield* Atom.get(localeAtom);
      if (now.locale === locale || now.locale === PSEUDO_LOCALE) {
        return;
      }
      yield* showLanguage(locale);
    }).pipe(Effect.ignore)
  ),
  Effect.forkScoped
);
