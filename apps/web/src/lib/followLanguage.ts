import {
  htmlLang,
  isSupportedLocale,
  loadMessages,
  PSEUDO_LOCALE,
  type UiLocale,
} from "@teak/i18n";
import { Data, Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { dataOf } from "./appStore/store";
import { queryAtom } from "./appStore/ui";
import {
  allowPseudoLocale,
  PSEUDO_LOCALE_PARAM,
  readLocaleCookie,
  writeLocaleCookie,
} from "./locale";
import { localeAtom } from "./localeAtom";
import { setPostHogPersonProperties } from "./posthog-client";
import { accountQueries } from "./queries/account";
import { locationAtom, routerAtom } from "./routerAtom";

class MessagesUnavailable extends Data.TaggedError("MessagesUnavailable")<{
  readonly cause: unknown;
}> {}

const speak = (locale: UiLocale) =>
  Effect.gen(function* () {
    const messages = yield* Effect.tryPromise({
      try: () => loadMessages(locale),
      catch: (cause) => new MessagesUnavailable({ cause }),
    });
    yield* Atom.set(localeAtom, { locale, messages });
    return messages;
  });

/** Shows the app in a language, and keeps it for the next page load. */
export const showLanguage = (locale: UiLocale) =>
  Effect.tap(speak(locale), () => Effect.sync(() => writeLocaleCookie(locale)));

/** Tells the page which language it is in, for fonts, hyphens and voices. */
const markPage = Atom.toStream(localeAtom).pipe(
  Stream.map(({ locale }) => htmlLang(locale)),
  Stream.changes,
  Stream.runForEach((lang) =>
    Effect.sync(() => {
      document.documentElement.lang = lang;
    })
  )
);

/** `?__locale=` shows the pseudo language, outside production. */
const pseudoLanguage = Atom.toStream(locationAtom).pipe(
  Stream.map(({ search }) => search[PSEUDO_LOCALE_PARAM]),
  Stream.changes,
  Stream.filter((asked) => allowPseudoLocale && asked === PSEUDO_LOCALE),
  Stream.runForEach(() => Effect.ignore(showLanguage(PSEUDO_LOCALE)))
);

/** Keeps the signed-in page in step with the language it is shown in. */
export const followLanguage = Effect.all(
  [Effect.forkScoped(markPage), Effect.forkScoped(pseudoLanguage)],
  { discard: true }
);

/**
 * The language for pages outside the signed-in app (the 404 page and the
 * root error page), read from the cookie in the browser. They render in
 * English first, since the server renders them without the cookie.
 */
export const followCookieLanguage = Effect.suspend(() => {
  const locale = readLocaleCookie();
  return locale === "en"
    ? Effect.void
    : Effect.forkScoped(Effect.andThen(Effect.ignore(speak(locale)), markPage));
});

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
      // Page titles come from the loaded routes.
      const router = yield* Atom.get(routerAtom);
      if (router) {
        yield* Effect.tryPromise(() => router.invalidate());
      }
    }).pipe(Effect.ignore)
  ),
  Effect.forkScoped
);
