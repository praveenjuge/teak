import { englishMessages, htmlLang, loadMessages } from "@teak/i18n";
import { I18nProvider } from "@teak/i18n/react";
import { Effect } from "effect";
import type { ReactNode } from "react";
import { readLocaleCookie } from "@/lib/locale";
import { useScoped } from "@/lib/scoped";
import { useSharedLocale } from "./useSharedLocale";

/**
 * The language for pages outside the signed-in app (the 404 page and the
 * root error page), read from the cookie in the browser. They render in
 * English first, since the server renders them without the cookie.
 */
export function CookieLocaleProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useSharedLocale({
    locale: "en",
    messages: englishMessages,
  });

  useScoped(() => {
    const locale = readLocaleCookie();
    if (locale === "en") {
      return Effect.void;
    }
    return Effect.tryPromise(() => loadMessages(locale)).pipe(
      Effect.flatMap((messages) =>
        Effect.sync(() => {
          setState({ locale, messages });
          document.documentElement.lang = htmlLang(locale);
        })
      ),
      Effect.ignore,
      Effect.forkScoped
    );
  }, [setState]);

  return (
    <I18nProvider locale={state.locale} messages={state.messages}>
      {children}
    </I18nProvider>
  );
}
