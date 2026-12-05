import { ConvexError } from "convex/values";
import type { Doc } from "./_generated/dataModel";

// The error every call for an account that moved to teak-api on Cloudflare
// fails with. It lives apart from `accountMove.ts` so owner resolution
// (`workos/identity.ts`) can refuse a moved account without importing the
// move job's card processing, which imports owner resolution back.

/**
 * Accounts that moved to teak-api on Cloudflare. Once an account moves, the
 * edge proxy sends the web app and Teak 1.0.99 and later to teak-api, so the
 * only calls that still reach Convex for it come from builds that talk to
 * Convex directly: 1.0.97 and older, which have no update screen. Every call
 * for a moved account fails with this error, and those builds show an
 * unknown code's message as written, so it is plain English.
 */
export const UPDATE_REQUIRED_CODE = "UPDATE_REQUIRED";

export const UPDATE_REQUIRED_ERROR = {
  code: UPDATE_REQUIRED_CODE,
  message:
    "This version of Teak can no longer sync. Update Teak from the App Store or Google Play to keep using it.",
} as const;

/** True for the error `refuseMovedAccount` throws, however it travelled. */
export const isUpdateRequiredError = (error: unknown): boolean =>
  error instanceof ConvexError &&
  (error.data as { code?: unknown } | null)?.code === UPDATE_REQUIRED_CODE;

/**
 * Refuses a moved account. Owner resolution (`workos/identity.ts`) runs it on
 * the owner row it already read, so every signed-in, API key, Connect and
 * stored-owner call pays nothing extra for it, and nothing writes to a moved
 * account. Sign-in alone answers "ok" without a write (`workosBootstrap.ts`),
 * so an old build gets past it to a library that says "Update Teak".
 */
export const refuseMovedAccount = (row: Doc<"users">): void => {
  if (row.movedToCloudflareAt !== undefined) {
    throw new ConvexError(UPDATE_REQUIRED_ERROR);
  }
};
