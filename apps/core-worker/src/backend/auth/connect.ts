import type { Doc } from "@teak/shared/model";
import { isWorkosIssuer, validateOAuthUrl } from "@teak/shared/oauthUrl";
import { CONNECT_CONSENT_ID, WORKOS_USER_ID } from "@teak/shared/workosIds";
import {
  PRODUCTION_WORKOS_RESOURCES,
  type WorkosResources,
  workosResourcesFor,
} from "@teak/shared/workosResources";
import { and, eq, lt } from "drizzle-orm";
import { Effect } from "effect";
import type { GlobalDatabaseFailed } from "../../services";
import { onGlobal } from "../../services/globalDatabase";
import { users, workosConsents } from "../global/schema";
import type { GlobalDb } from "../reads/context";
import { documentsFrom } from "../reads/documents";
import { checkSessionOwner } from "../reads/session";
import { newDocumentId } from "../writes/store";
import {
  connectTokenPrincipal,
  type WorkosConnectPrincipal,
  type WorkosResource,
} from "./workosConnectTokens";

// WorkOS Connect (OAuth) access tokens on `/v1` and `/mcp`: the Connect
// branch of `publicApi/http/auth.ts`, the issuer and audiences `env.ts`
// reads, and `workosConsents.ts`'s consent check, against D1
// `workos_consents` and `users`. A token is verified against the issuer's
// keys for the resource it was asked for (`shared/workosConnectTokens.ts`),
// then its consent: the owner its WorkOS user maps to, with a verified
// address, and a consent that isn't revoked or bound to someone else. A
// consent seen for the first time is recorded, and one not seen for five
// minutes is touched. Rate limits stay with the caller.

export interface ConnectEnv {
  WORKOS_AUTHKIT_DOMAIN?: string;
  WORKOS_RESOURCE_ORIGIN?: string;
}

/** `findWorkosConnectIssuer`: the issuer, when it is one Teak trusts. */
export const connectIssuer = (env: ConnectEnv): string | undefined => {
  const value = env.WORKOS_AUTHKIT_DOMAIN;
  return value && isWorkosIssuer(value) ? value : undefined;
};

/** `findWorkosResources`: the token audiences, Teak's when unset. */
export const connectResources = (
  env: ConnectEnv
): WorkosResources | undefined => {
  const value = env.WORKOS_RESOURCE_ORIGIN;
  if (value === undefined) {
    return PRODUCTION_WORKOS_RESOURCES;
  }
  let origin: string | undefined;
  try {
    origin = validateOAuthUrl(value, true).origin;
  } catch {
    origin = undefined;
  }
  return origin === value ? workosResourcesFor(value) : undefined;
};

const LAST_SEEN_INTERVAL_MS = 5 * 60 * 1000;

export type ConsentAuthorization =
  | { status: "ok"; teakUserId: string }
  | { reason: string; status: "denied" };

type ConsentDoc = Doc<"workosConsents">;

/**
 * `resolveOwner` for a Connect token, which carries no verification of its
 * own: the one owner of the WorkOS user, whose stored address is verified.
 */
export const connectOwner = Effect.fnUntraced(function* (
  db: GlobalDb,
  workosUserId: string
) {
  const rows = documentsFrom<Doc<"users">>(
    users,
    yield* onGlobal(db, (global) =>
      global
        .select()
        .from(users)
        .where(eq(users.workosUserId, workosUserId))
        .limit(2)
        .values()
    )
  );
  const [row] = rows;
  if (rows.length !== 1 || !row) {
    return {
      status: "denied",
      reason: rows.length ? "duplicate_mapping" : "missing_mapping",
    } satisfies ConsentAuthorization;
  }
  // A session token's own claim stands in for the stored one there; here
  // only the stored address counts, so an unset one is unverified.
  return checkSessionOwner(row, row.emailVerified === true);
});

/**
 * `checkConsent` then `authorizeConnectConsent`, without the rate limit: the
 * owner a verified token acts as. It writes the consent's first and latest
 * use.
 */
export const consentAuthorization = Effect.fn("auth.consentAuthorization")(
  function* (
    db: GlobalDb,
    principal: WorkosConnectPrincipal,
    { now }: { now: number }
  ): Effect.fn.Return<ConsentAuthorization, GlobalDatabaseFailed> {
    if (
      !(
        CONNECT_CONSENT_ID.test(principal.consentId) &&
        WORKOS_USER_ID.test(principal.workosUserId) &&
        principal.clientId
      ) ||
      principal.clientId.length > 2048
    ) {
      return { status: "denied", reason: "invalid_credential" };
    }
    const owner = yield* connectOwner(db, principal.workosUserId);
    if (owner.status !== "ok") {
      return owner;
    }
    const matches = documentsFrom<ConsentDoc>(
      workosConsents,
      yield* onGlobal(db, (global) =>
        global
          .select()
          .from(workosConsents)
          .where(eq(workosConsents.consentId, principal.consentId))
          .limit(2)
          .values()
      )
    );
    if (matches.length > 1) {
      return { status: "denied", reason: "duplicate_consent" };
    }
    const [existing] = matches;
    if (existing?.revokedAt !== undefined) {
      return { status: "denied", reason: "revoked_consent" };
    }
    if (
      existing &&
      (existing.userId !== owner.teakUserId ||
        existing.workosUserId !== principal.workosUserId ||
        existing.clientId !== principal.clientId)
    ) {
      return { status: "denied", reason: "consent_binding_conflict" };
    }
    if (!existing) {
      yield* onGlobal(db, (global) =>
        global.insert(workosConsents).values({
          id: newDocumentId(),
          creationTime: now,
          consentId: principal.consentId,
          userId: owner.teakUserId,
          workosUserId: principal.workosUserId,
          clientId: principal.clientId,
          firstSeenAt: now,
          lastSeenAt: now,
        })
      );
    } else if (now - existing.lastSeenAt >= LAST_SEEN_INTERVAL_MS) {
      // `touchConsent`: a parallel request may have moved it on already.
      yield* onGlobal(db, (global) =>
        global
          .update(workosConsents)
          .set({ lastSeenAt: now })
          .where(
            and(
              eq(workosConsents.id, existing._id),
              lt(workosConsents.lastSeenAt, now)
            )
          )
      );
    }
    return owner;
  }
);

export type ConnectCheck =
  | { clientId: string; status: "ok"; teakUserId: string }
  | {
      reason: string;
      status: "refused";
      /** Our configuration, not the caller's credential. */
      unconfigured: boolean;
    };

const TOKEN_REFUSALS = {
  invalid: "invalid_token",
  expired: "expired_token",
  jwks_unavailable: "jwks_unavailable",
} as const;

/**
 * A bearer that has a Connect token's shape, checked for `resource`: the
 * owner and client it acts as, or why it is refused.
 */
export const connectCheck = Effect.fn("auth.connectCheck")(function* (
  env: ConnectEnv,
  db: GlobalDb,
  token: string,
  { now = Date.now(), resource }: { now?: number; resource: WorkosResource }
): Effect.fn.Return<ConnectCheck, GlobalDatabaseFailed> {
  const issuer = connectIssuer(env);
  if (!issuer) {
    return {
      status: "refused",
      reason: "issuer_unconfigured",
      unconfigured: true,
    };
  }
  const resources = connectResources(env);
  if (!resources) {
    return {
      status: "refused",
      reason: "resource_unconfigured",
      unconfigured: true,
    };
  }
  const verified = yield* connectTokenPrincipal(token, {
    issuer,
    audience: resources[resource],
  });
  if (verified.status === "refused") {
    return {
      status: "refused",
      reason: TOKEN_REFUSALS[verified.reason],
      unconfigured: false,
    };
  }
  const { principal } = verified;
  const owner = yield* consentAuthorization(db, principal, { now });
  if (owner.status !== "ok") {
    return {
      status: "refused",
      reason: `owner_${owner.reason}`,
      unconfigured: false,
    };
  }
  return {
    status: "ok",
    clientId: principal.clientId,
    teakUserId: owner.teakUserId,
  };
});
