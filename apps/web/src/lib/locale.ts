import {
  LOCALE_COOKIE,
  resolveUiLocale,
  type UiLocale,
} from "@teak/shared/i18n";

const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export const allowPseudoLocale = process.env.NODE_ENV !== "production";

export const localeFromCookie = (value: string | undefined): UiLocale =>
  resolveUiLocale(value, { allowPseudo: allowPseudoLocale });

export const writeLocaleCookie = (locale: UiLocale) => {
  // eslint-disable-next-line unicorn/no-document-cookie -- the server reads this cookie on the next render, which Cookie Store can't promise in every browser.
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax`;
};

export const readLocaleCookie = (): UiLocale => {
  const prefix = `${LOCALE_COOKIE}=`;
  const entry = document.cookie
    .split("; ")
    .find((part) => part.startsWith(prefix));
  return localeFromCookie(entry?.slice(prefix.length));
};

export const clearLocaleCookie = () => {
  // eslint-disable-next-line unicorn/no-document-cookie -- see writeLocaleCookie.
  document.cookie = `${LOCALE_COOKIE}=; path=/; max-age=0; samesite=lax`;
};

export const PSEUDO_LOCALE_PARAM = "__locale";
