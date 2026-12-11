import { Effect } from "effect";
import { validateOAuthUrl } from "teak-sdk";
import { browser } from "wxt/browser";
import { readStored } from "./browserCall";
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

/** The account the extension saves for; none when signed out or unreadable. */
export const captureOwner: Effect.Effect<string | undefined> = Effect.suspend(
  () => readStored(browser.storage.local, captureOwnerKey())
).pipe(
  Effect.map((owner) => (typeof owner === "string" ? owner : undefined)),
  Effect.orElseSucceed(() => undefined)
);
