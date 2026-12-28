import {
  isWorkosIssuer,
  validateOAuthUrl,
} from "@teak/shared/account/oauthUrl";
import {
  PRODUCTION_WORKOS_RESOURCES,
  type WorkosResources,
  workosResourcesFor,
} from "@teak/shared/account/workosResources";
import { Clock, Effect, Result } from "effect";
import type { GlobalDatabaseFailed } from "../../services";
import { asGlobalFailure } from "../../services/globalDatabase";
import type { Doc } from "../documents/model";
import { users, workosConsents } from "../global/schema";
import type { GlobalDb } from "../reads/context";
import { documentsOfRows } from "../reads/documents";
import { checkSessionOwner } from "../reads/session";
import { CONNECT_CONSENT_ID, WORKOS_USER_ID } from "../workos/ids";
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

export const connectIssuer = (env: ConnectEnv): string | undefined => {
  const value = env.WORKOS_AUTHKIT_DOMAIN;
  return value && isWorkosIssuer(value) ? value : undefined;
};

export const connectResources = (
  env: ConnectEnv
): WorkosResources | undefined => {
  const value = env.WORKOS_RESOURCE_ORIGIN;
  if (value === undefined) {
    return PRODUCTION_WORKOS_RESOURCES;
  }
  let origin: string | undefined;
  const originResult = Result.try(() => validateOAuthUrl(value, true).origin);
  if (Result.isFailure(originResult)) {
    origin = undefined;
  } else {
    origin = originResult.success;
  }
  return origin === value ? workosResourcesFor(value) : undefined;
};

const LAST_SEEN_INTERVAL_MS = 5 * 60 * 1000;

export type ConsentAuthorization =
  { status: "ok"; teakUserId: string } | { reason: string; status: "denied" };

type ConsentDoc = Doc<"workosConsents">;

/**
 * `resolveOwner` for a Connect token, which carries no verification of its
 * own: the one owner of the WorkOS user, whose stored address is verified.
 */
export const connectOwner = Effect.fnUntraced(function* (
  db: GlobalDb,
  workosUserId: string
) {
  const { sql } = db;
  const rows = documentsOfRows<Doc<"users">>(
    users,
    yield* asGlobalFailure(
      sql`SELECT * FROM users WHERE workos_user_id = ${workosUserId} LIMIT 2`
    )
  );
  const [row] = rows;
  if (rows.length !== 1 || !row) {
    return {
      status: "denied",
      reason: rows.length ? "duplicate_mapping" : "missing_mapping",
    } satisfies ConsentAuthorization;
  }
  return checkSessionOwner(row, row.emailVerified === true);
});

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
    const { sql } = db;
    const matches = documentsOfRows<ConsentDoc>(
      workosConsents,
      yield* asGlobalFailure(
        sql`SELECT * FROM workos_consents WHERE consent_id = ${principal.consentId} LIMIT 2`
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
      yield* asGlobalFailure(
        sql`INSERT INTO workos_consents ${sql.insert({
          id: newDocumentId(),
          creation_time: now,
          consent_id: principal.consentId,
          user_id: owner.teakUserId,
          workos_user_id: principal.workosUserId,
          client_id: principal.clientId,
          first_seen_at: now,
          last_seen_at: now,
        })}`
      );
    } else if (now - existing.lastSeenAt >= LAST_SEEN_INTERVAL_MS) {
      yield* asGlobalFailure(
        sql`UPDATE workos_consents SET last_seen_at = ${now} WHERE id = ${existing.id} AND last_seen_at < ${now}`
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

export const connectCheck = Effect.fn("auth.connectCheck")(function* (
  env: ConnectEnv,
  db: GlobalDb,
  token: string,
  { now, resource }: { now?: number; resource: WorkosResource }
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
  const owner = yield* consentAuthorization(db, principal, {
    now: now ?? (yield* Clock.currentTimeMillis),
  });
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
