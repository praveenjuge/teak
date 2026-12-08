import { validateOAuthUrl } from "teak-sdk";
import { browser } from "wxt/browser";
import { getApiUrl } from "./env";

const baseUrl = (url: string) => {
  const parsed = validateOAuthUrl(url, Boolean(import.meta.env.DEV));
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
};

/** The Teak API base URL: an origin, or an origin and a path such as `/api`. */
export const teakSite = () => baseUrl(getApiUrl());

/** Development builds keep each API's sign-in apart in storage. */
export const siteStorageKey = (name: string) =>
  import.meta.env.DEV ? `${name}:${teakSite()}` : name;
export const captureOwnerKey = () => siteStorageKey("teakOAuthOwner");

export async function getCaptureOwner(): Promise<string | undefined> {
  const owner = (await browser.storage.local.get(captureOwnerKey()))[
    captureOwnerKey()
  ];
  return typeof owner === "string" ? owner : undefined;
}
