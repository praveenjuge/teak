import type { TeakTranslator } from "@teak/i18n";

const RESTRICTED_PREFIXES = [
  "chrome://",
  "chrome-extension://",
  "chrome-search://",
  "chrome-untrusted://",
  "devtools://",
  "edge://",
  "brave://",
  "opera://",
  "vivaldi://",
  "moz-extension://",
  "edge-extension://",
  "about:",
  "data:",
  "file://",
  "view-source:",
  "filesystem:",
];

// Browsers block extensions on their own add-on stores, even over https.
const EXTENSION_STORES: { host: string; path?: string }[] = [
  { host: "chromewebstore.google.com" },
  { host: "chrome.google.com", path: "/webstore" },
  { host: "microsoftedge.microsoft.com", path: "/addons" },
  { host: "addons.mozilla.org" },
];

const parseUrl = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

const isExtensionStoreUrl = (url: string): boolean => {
  const parsed = parseUrl(url);
  if (!parsed) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return EXTENSION_STORES.some(
    (store) =>
      host === store.host &&
      (!store.path ||
        parsed.pathname === store.path ||
        parsed.pathname.startsWith(`${store.path}/`))
  );
};

export function isRestrictedUrl(url?: string): boolean {
  if (!url) {
    return true;
  }
  const lower = url.toLowerCase();
  return (
    RESTRICTED_PREFIXES.some((prefix) => lower.startsWith(prefix)) ||
    isExtensionStoreUrl(url)
  );
}

/** Why the extension can't save from `url`, in the account's language. */
export function restrictedUrlMessage(
  t: TeakTranslator<"extension.toolbar">,
  url?: string
): string {
  if (url && isExtensionStoreUrl(url)) {
    return t("storePage");
  }
  const scheme = url ? parseUrl(url)?.protocol : undefined;
  return scheme ? t("schemePage", { scheme }) : t("thisPage");
}
