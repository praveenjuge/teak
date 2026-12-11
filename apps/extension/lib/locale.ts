import {
  createTeakTranslator,
  DEFAULT_LOCALE,
  englishMessages,
  isSupportedLocale,
  loadMessages,
  type Messages,
  PSEUDO_LOCALE,
  resolveUiLocale,
  type TeakTranslator,
  type UiLocale,
  withEnglishFallback,
} from "@teak/i18n";
import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { type Browser, browser } from "wxt/browser";
import { browserCall, readStored } from "./browserCall";

/** The account's language, as `/v1/me` last reported it. Kept after sign-out. */
export const LOCALE_KEY = "teakLocale";
export const LOCALE_OVERRIDE_KEY = "teakLocaleOverride";

const IS_DEV = Boolean(import.meta.env.DEV);

interface LocaleOptions {
  allowPseudo?: boolean;
}

/** The language the extension shows; English when nothing is stored. */
export const readUiLocale = ({
  allowPseudo = IS_DEV,
}: LocaleOptions = {}): Effect.Effect<UiLocale> =>
  Effect.gen(function* () {
    if (allowPseudo) {
      const override = yield* readStored(
        browser.storage.local,
        LOCALE_OVERRIDE_KEY
      );
      if (override === PSEUDO_LOCALE) {
        return PSEUDO_LOCALE;
      }
    }
    return resolveUiLocale(
      yield* readStored(browser.storage.local, LOCALE_KEY)
    );
  }).pipe(Effect.orElseSucceed((): UiLocale => DEFAULT_LOCALE));

/** Keeps the account's language from `/v1/me`; writes only a change. */
export const rememberAccountLocale = Effect.fn("locale.remember")(function* (
  value: unknown
) {
  if (value === undefined || value === null) {
    return;
  }
  const locale = isSupportedLocale(value) ? value : DEFAULT_LOCALE;
  const stored = yield* readStored(browser.storage.local, LOCALE_KEY);
  // Writing only a change keeps the menus from rebuilding on every popup.
  if (stored !== locale) {
    yield* browserCall("storage.set", () =>
      browser.storage.local.set({ [LOCALE_KEY]: locale })
    );
  }
});

/** Turns the development pseudo-locale on or off. */
export const setPseudoLocale = (on: boolean) =>
  on
    ? browserCall("storage.set", () =>
        browser.storage.local.set({ [LOCALE_OVERRIDE_KEY]: PSEUDO_LOCALE })
      )
    : browserCall("storage.remove", () =>
        browser.storage.local.remove(LOCALE_OVERRIDE_KEY)
      );

export const isLocaleChange = (
  changes: Record<string, Browser.storage.StorageChange>,
  areaName: string
): boolean =>
  areaName === "local" &&
  (LOCALE_KEY in changes || LOCALE_OVERRIDE_KEY in changes);

/** Each change to the stored language, for as long as the stream runs. */
export const localeChanges: Stream.Stream<void> = Stream.callback<void>(
  (queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const handle = (
          changes: Record<string, Browser.storage.StorageChange>,
          areaName: string
        ) => {
          if (isLocaleChange(changes, areaName)) {
            Queue.offerUnsafe(queue, undefined);
          }
        };
        browser.storage.onChanged.addListener(handle);
        return handle;
      }),
      (handle) =>
        Effect.sync(() => browser.storage.onChanged.removeListener(handle))
    )
);

/** A language's message catalog could not be loaded. */
export class LocaleMessagesUnavailable extends Data.TaggedError(
  "LocaleMessagesUnavailable"
)<{ readonly locale: UiLocale; readonly cause: unknown }> {}

/** A language's messages, with English for any it lacks. */
export const localeMessages = (
  locale: UiLocale
): Effect.Effect<Messages, LocaleMessagesUnavailable> =>
  Effect.tryPromise({
    try: () => loadMessages(locale),
    catch: (cause) => new LocaleMessagesUnavailable({ locale, cause }),
  }).pipe(Effect.map(withEnglishFallback));

export interface BackgroundStrings {
  contextMenu: TeakTranslator<"extension.contextMenu">;
  inline: TeakTranslator<"extension.inline">;
  locale: UiLocale;
  omnibox: TeakTranslator<"extension.omnibox">;
  popupStatus: TeakTranslator<"extension.popup.status">;
  toolbar: TeakTranslator<"extension.toolbar">;
}

export const backgroundStrings = (
  locale: UiLocale,
  messages: Messages
): BackgroundStrings => ({
  contextMenu: createTeakTranslator(locale, messages, "extension.contextMenu"),
  inline: createTeakTranslator(locale, messages, "extension.inline"),
  locale,
  omnibox: createTeakTranslator(locale, messages, "extension.omnibox"),
  popupStatus: createTeakTranslator(locale, messages, "extension.popup.status"),
  toolbar: createTeakTranslator(locale, messages, "extension.toolbar"),
});

export const ENGLISH_STRINGS = backgroundStrings(
  DEFAULT_LOCALE,
  englishMessages
);

interface LocaleState {
  readonly loaded: number;
  /** The last load started; `loaded` catches up when it ends. */
  readonly started: number;
  readonly strings: BackgroundStrings;
}

/**
 * The background's strings in the account's language. They start in
 * English, load the stored language, and reload whenever it changes; the
 * latest change wins even when an earlier load ends after it.
 */
export class BackgroundLocale extends Context.Service<
  BackgroundLocale,
  {
    /** The strings held now, English until the stored language loads. */
    readonly current: Effect.Effect<BackgroundStrings>;
    /** The strings once the latest load has ended. */
    readonly ready: Effect.Effect<BackgroundStrings>;
    /** The strings after each language change. */
    readonly changes: Stream.Stream<BackgroundStrings>;
  }
>()("teak/extension/BackgroundLocale") {
  static readonly layer = ({ allowPseudo = IS_DEV }: LocaleOptions = {}) =>
    Layer.effect(
      BackgroundLocale,
      Effect.gen(function* () {
        const state = yield* SubscriptionRef.make<LocaleState>({
          started: 0,
          loaded: 0,
          strings: ENGLISH_STRINGS,
        });
        const load = Effect.gen(function* () {
          const mine = yield* SubscriptionRef.modify(state, (now) => [
            now.started + 1,
            { ...now, started: now.started + 1 },
          ]);
          const locale = yield* readUiLocale({ allowPseudo });
          const next = yield* localeMessages(locale).pipe(
            Effect.map((messages) => backgroundStrings(locale, messages)),
            Effect.option
          );
          yield* SubscriptionRef.update(state, (now) =>
            // A later change may have finished first; it wins.
            mine < now.loaded
              ? now
              : {
                  ...now,
                  loaded: mine,
                  // A failed load keeps the strings already shown.
                  strings: Option.getOrElse(next, () => now.strings),
                }
          );
        });
        yield* Effect.forkScoped(load);
        yield* localeChanges.pipe(
          Stream.runForEach(() => Effect.forkScoped(load)),
          Effect.forkScoped
        );
        const settled = SubscriptionRef.changes(state).pipe(
          Stream.filter((now) => now.loaded === now.started && now.started > 0)
        );
        return BackgroundLocale.of({
          current: Effect.map(SubscriptionRef.get(state), (now) => now.strings),
          ready: settled.pipe(
            Stream.runHead,
            Effect.map((now) =>
              Option.match(now, {
                onNone: () => ENGLISH_STRINGS,
                onSome: (found) => found.strings,
              })
            )
          ),
          changes: settled.pipe(
            Stream.map((now) => now.loaded),
            Stream.changes,
            Stream.drop(1),
            Stream.mapEffect(() =>
              Effect.map(SubscriptionRef.get(state), (now) => now.strings)
            )
          ),
        });
      })
    );
}
