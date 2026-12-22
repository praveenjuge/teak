import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { englishMessages } from "@teak/i18n";
import { I18nProvider } from "@teak/i18n/react";
import { type ReactNode, useContext, useState } from "react";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
import { followCookieLanguage, followLanguage } from "@/lib/followLanguage";
import { type LocaleState, localeAtom } from "@/lib/localeAtom";

const ENGLISH: LocaleState = { locale: "en", messages: englishMessages };

/** Shares the language in `localeAtom` with the React views under it. */
function Language({
  children,
  follow,
  initial,
}: {
  children: ReactNode;
  follow: typeof followLanguage | typeof followCookieLanguage;
  initial: LocaleState;
}) {
  const registry = useContext(RegistryContext);
  // Set before the first child renders.
  useState(() => registry.set(localeAtom, initial));
  useAppScoped(() => follow, [follow]);
  const { locale, messages } = useAtomValue(localeAtom);
  return (
    <I18nProvider locale={locale} messages={messages}>
      {children}
    </I18nProvider>
  );
}

/** The signed-in app's language, as the session loaded it. */
export const LocaleProvider = ({
  children,
  initial,
}: {
  children: ReactNode;
  initial: LocaleState;
}) => (
  <Language follow={followLanguage} initial={initial}>
    {children}
  </Language>
);

/** The language for pages outside the signed-in app, from the cookie. */
export const CookieLocaleProvider = ({ children }: { children: ReactNode }) => (
  <Language follow={followCookieLanguage} initial={ENGLISH}>
    {children}
  </Language>
);
