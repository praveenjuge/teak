import type { Doc } from "@teak/convex/_generated/dataModel";
import { isWorkosIssuer, validateOAuthUrl } from "@teak/convex/shared/oauthUrl";
import {
  verifyWorkosConnectTokenSignature,
  type WorkosConnectPrincipal,
  type WorkosResource,
} from "@teak/convex/shared/workosConnectTokens";
import {
  CONNECT_CONSENT_ID,
  WORKOS_USER_ID,
} from "@teak/convex/shared/workosIds";
import {
  PRODUCTION_WORKOS_RESOURCES,
  type WorkosResources,
  workosResourcesFor,
} from "@teak/convex/shared/workosResources";
import { and, eq, lt } from "drizzle-orm";
import { users, workosConsents } from "../global/schema";
import type { GlobalDb } from "../reads/context";
import { documentsFrom } from "../reads/documents";
import { checkSessionOwner } from "../reads/session";
import { newDocumentId } from "../writes/store";

// WorkOS Connect (OAuth) access tokens on `/v1` and `/mcp`: the Connect
// branch of `publicApi/http/auth.ts`, the issuer and audiences `env.ts`
// reads, and `workosConsents.ts`'s consent check, against D1
// `workos_consents` and `users`. A token is verified against the issuer's
// keys for the resource it was asked for (`shared/workosConnectTokens.ts`),
// then its consent: the owner its WorkOS user maps to, with a verified
// address, and a consent that isn't revoked or bound to someone else. A
// consent seen for the first time is recorded, and one not seen for five
// minutes is touched, only where teak-api takes writes; elsewhere D1 is
// Convex's copy and Convex records them. Rate limits stay with the caller.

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
const resolveConnectOwner = async (
  db: GlobalDb,
  workosUserId: string
): Promise<ConsentAuthorization> => {
  const rows = documentsFrom<Doc<"users">>(
    users,
    await db
      .select()
      .from(users)
      .where(eq(users.workosUserId, workosUserId))
      .limit(2)
      .values()
  );
  const [row] = rows;
  if (rows.length !== 1 || !row) {
    return {
      status: "denied",
      reason: rows.length ? "duplicate_mapping" : "missing_mapping",
    };
  }
  // A session token's own claim stands in for the stored one there; here
  // only the stored address counts, so an unset one is unverified.
  return checkSessionOwner(row, row.emailVerified === true);
};

/**
 * Whether teak-api keeps an owner's consents: where it takes the owner's
 * writes (src/writeAccess.ts), since Convex keeps them otherwise.
 */
export type RecordConsent = (teakUserId: string) => Promise<boolean>;

/**
 * `checkConsent` then `authorizeConnectConsent`, without the rate limit: the
 * owner a verified token acts as. Where `record` says so for the owner, it
 * writes the consent's first and latest use.
 */
export const authorizeConsent = async (
  db: GlobalDb,
  principal: WorkosConnectPrincipal,
  { now, record: recordFor }: { now: number; record: RecordConsent }
): Promise<ConsentAuthorization> => {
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
  const owner = await resolveConnectOwner(db, principal.workosUserId);
  if (owner.status !== "ok") {
    return owner;
  }
  const matches = documentsFrom<ConsentDoc>(
    workosConsents,
    await db
      .select()
      .from(workosConsents)
      .where(eq(workosConsents.consentId, principal.consentId))
      .limit(2)
      .values()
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
  const due = !existing || now - existing.lastSeenAt >= LAST_SEEN_INTERVAL_MS;
  const record = due && (await recordFor(owner.teakUserId));
  if (record && !existing) {
    await db.insert(workosConsents).values({
      id: newDocumentId(),
      creationTime: now,
      consentId: principal.consentId,
      userId: owner.teakUserId,
      workosUserId: principal.workosUserId,
      clientId: principal.clientId,
      firstSeenAt: now,
      lastSeenAt: now,
    });
  } else if (
    record &&
    existing &&
    now - existing.lastSeenAt >= LAST_SEEN_INTERVAL_MS
  ) {
    // `touchConsent`: a parallel request may have moved it on already.
    await db
      .update(workosConsents)
      .set({ lastSeenAt: now })
      .where(
        and(
          eq(workosConsents.id, existing._id),
          lt(workosConsents.lastSeenAt, now)
        )
      );
  }
  return owner;
};

export type ConnectCheck =
  | { clientId: string; status: "ok"; teakUserId: string }
  | {
      reason: string;
      status: "refused";
      /** Our configuration, not the caller's credential. */
      unconfigured: boolean;
    };

/**
 * A bearer that has a Connect token's shape, checked for `resource`: the
 * owner and client it acts as, or why it is refused.
 */
export const checkConnectToken = async (
  env: ConnectEnv,
  db: GlobalDb,
  token: string,
  {
    now = Date.now(),
    record,
    resource,
  }: { now?: number; record: RecordConsent; resource: WorkosResource }
): Promise<ConnectCheck> => {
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
  let jwksUnavailable = false;
  let tokenExpired = false;
  const principal = await verifyWorkosConnectTokenSignature(token, {
    issuer,
    audience: resources[resource],
    onExpired: () => {
      tokenExpired = true;
    },
    onUnavailable: () => {
      jwksUnavailable = true;
    },
  });
  if (!principal) {
    let reason = "invalid_token";
    if (jwksUnavailable) {
      reason = "jwks_unavailable";
    } else if (tokenExpired) {
      reason = "expired_token";
    }
    return { status: "refused", reason, unconfigured: false };
  }
  const owner = await authorizeConsent(db, principal, { now, record });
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
};
