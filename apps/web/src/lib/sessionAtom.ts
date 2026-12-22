import * as Atom from "effect/reactivity/Atom";

export interface PageSession {
  /** The last ask for an access token failed (offline, or refused). */
  readonly failed: boolean;
  /**
   * - `checking`: the first access token is still on its way.
   * - `ready`: the page has had one, and the backend hasn't refused it.
   * - `ended`: signed out elsewhere, given up renewing, or refused by the
   *   backend even with a fresh token.
   */
  readonly phase: "checking" | "ready" | "ended";
  readonly sessionId: string | null;
  /** The person's WorkOS user id, null outside the signed-in app. */
  readonly userId: string | null;
}

export const NO_SESSION: PageSession = {
  failed: false,
  phase: "ended",
  sessionId: null,
  userId: null,
};

/**
 * Who this page is signed in as, and whether that still holds. The server
 * sets the person; `lib/accessToken.ts` keeps the rest up to date.
 */
export const sessionAtom = Atom.make<PageSession>(NO_SESSION).pipe(
  Atom.keepAlive
);
