import { useLocation } from "@tanstack/react-router";
import {
  htmlLang,
  loadMessages,
  type PartialMessages,
  PSEUDO_LOCALE,
  type UiLocale,
} from "@teak/i18n";
import { I18nProvider } from "@teak/i18n/react";
import { Effect } from "effect";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
} from "react";
import {
  allowPseudoLocale,
  PSEUDO_LOCALE_PARAM,
  writeLocaleCookie,
} from "@/lib/locale";
import { useScoped } from "@/lib/scoped";
import { useSharedLocale } from "./useSharedLocale";

interface LocaleSwitch {
  locale: UiLocale;
  switchLocale: (next: UiLocale) => Promise<void>;
}

const LocaleSwitchContext = createContext<LocaleSwitch | null>(null);

export function LocaleProvider({
  children,
  initialLocale,
  initialMessages,
}: {
  children: ReactNode;
  initialLocale: UiLocale;
  initialMessages: PartialMessages;
}) {
  const [state, setState] = useSharedLocale({
    locale: initialLocale,
    messages: initialMessages,
  });

  const requestedLocale = useLocation({
    select: (location): string | undefined => {
      const value: unknown = location.search[PSEUDO_LOCALE_PARAM];
      return typeof value === "string" ? value : undefined;
    },
  });

  const switchLocale = useCallback(
    (next: UiLocale) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const messages = yield* Effect.promise(() => loadMessages(next));
          writeLocaleCookie(next);
          setState({ locale: next, messages });
        })
      ),
    [setState]
  );

  useScoped(
    () =>
      Effect.sync(() => {
        document.documentElement.lang = htmlLang(state.locale);
      }),
    [state.locale]
  );

  useScoped(
    () =>
      allowPseudoLocale && requestedLocale === PSEUDO_LOCALE
        ? Effect.tryPromise(() => switchLocale(PSEUDO_LOCALE)).pipe(
            Effect.ignore,
            Effect.forkDetach
          )
        : Effect.void,
    [requestedLocale, switchLocale]
  );

  const value = useMemo(
    () => ({ locale: state.locale, switchLocale }),
    [state.locale, switchLocale]
  );

  return (
    <LocaleSwitchContext.Provider value={value}>
      <I18nProvider locale={state.locale} messages={state.messages}>
        {children}
      </I18nProvider>
    </LocaleSwitchContext.Provider>
  );
}

export const useLocaleSwitch = (): LocaleSwitch | null =>
  useContext(LocaleSwitchContext);
