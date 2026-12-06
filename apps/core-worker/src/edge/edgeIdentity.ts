import { sha256Hex } from "@teak/files-protocol";
import { bearerCredentialKind, parseBearer } from "@teak/shared/bearer";
import { verifyWorkosConnectTokenSignature } from "@teak/shared/workosConnectTokens";
import { workosResourcesFor } from "@teak/shared/workosResources";
import { drizzle } from "drizzle-orm/d1";
import { resolveConnectOwner } from "../backend/auth/connect";
import { usableKeyOwner } from "../backend/auth/v1Caller";
import type { Env as BackendEnv } from "../backend/env";
import * as globalSchema from "../backend/global/schema";
import type { ApiProxyEnv, BackendEdge } from "./apiProxy";
import { isMcpPathname } from "./mcpEdge";

const WORKOS_USER_ID = /^user_[0-9A-Za-z]{1,64}$/u;
const API_KEY_MAX_LENGTH = 256;

/**
 * What the edge asks the backend about (`backendEdge(...).identity`, in
 * src/backend/index.ts): the API key itself (checked as `/v1` checks it; the
 * proxied request hands it over anyway) or a verified WorkOS token's user.
 * The answer is the owner's Teak user ID, or null.
 */
export type EdgeIdentityLookup = { apiKey: string } | { workosUserId: string };

export const parseEdgeIdentityLookup = (
  value: unknown
): EdgeIdentityLookup | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  if (Object.keys(value).length !== 1) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.apiKey === "string" &&
    record.apiKey.length > 0 &&
    record.apiKey.length <= API_KEY_MAX_LENGTH
  ) {
    return { apiKey: record.apiKey };
  }
  if (
    typeof record.workosUserId === "string" &&
    WORKOS_USER_ID.test(record.workosUserId)
  ) {
    return { workosUserId: record.workosUserId };
  }
  return null;
};

/** The edge identity cache's entry for an API key, by its token's hash. */
export const edgeIdentityKeyForToken = (tokenHash: string) =>
  `key:${tokenHash}` as const;

/** The edge identity cache's entry for a WorkOS user. */
export const edgeIdentityKeyForWorkosUser = (workosUserId: string) =>
  `workos:${workosUserId}` as const;

/**
 * The backend's answer to a lookup: the owner it would take the credential
 * for (an API key checked as `/v1` checks it, a verified WorkOS token's user
 * as a Connect token's owner is found), read from D1 without writing. It is
 * identity for limiting only: the request is still authenticated when it
 * arrives.
 */
export const edgeIdentityOwner = async (
  env: Pick<BackendEnv, "GLOBAL_DB">,
  lookup: unknown
): Promise<string | null> => {
  const credential = parseEdgeIdentityLookup(lookup);
  if (!credential) {
    return null;
  }
  const db = drizzle(env.GLOBAL_DB, { schema: globalSchema });
  if ("apiKey" in credential) {
    return await usableKeyOwner(db, credential.apiKey, Date.now());
  }
  const owner = await resolveConnectOwner(db, credential.workosUserId);
  return owner.status === "ok" ? owner.teakUserId : null;
};

export interface EdgeIdentityEnv extends ApiProxyEnv {
  EDGE_IDENTITY?: KVNamespace;
  /** The issuer of Connect (OAuth) tokens. */
  WORKOS_AUTHKIT_DOMAIN?: string;
}

export type EdgeIdentity =
  | { key: `user:${string}`; source: "api_key" | "oauth" }
  | { key: `workos:${string}`; source: "oauth" }
  | {
      key: `ip:${string}`;
      lookup?: "charged" | "refused";
      source: "address";
    };

export const EDGE_IDENTITY_KNOWN_TTL_SECONDS = 300;
/** KV's minimum TTL, so a brand-new key is recognized within a minute. */
export const EDGE_IDENTITY_UNKNOWN_TTL_SECONDS = 60;
const LOOKUP_TIMEOUT_MS = 2000;

export interface EdgeIdentityDeps {
  chargeLookup?: () => Promise<"charged" | "refused" | "uncharged">;
  verifyToken?: typeof verifyWorkosConnectTokenSignature;
}

const IPV4_MAPPED_REGEX = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/u;
const HEXTET_REGEX = /^[0-9a-f]{1,4}$/u;

/**
 * The address a limit counts against. A host is routinely handed a whole
 * IPv6 /64, so an IPv6 client is one bucket per /64: otherwise it could take
 * a fresh address, and a fresh bucket, for every request.
 */
export const addressBucket = (address: string): string => {
  const lower = address.trim().toLowerCase();
  if (!lower.includes(":")) {
    return lower;
  }
  const mapped = IPV4_MAPPED_REGEX.exec(lower);
  if (mapped?.[1]) {
    return mapped[1];
  }
  const halves = lower.split("::");
  if (halves.length > 2) {
    return lower;
  }
  const groupsOf = (part: string | undefined): string[] =>
    part ? part.split(":") : [];
  const head = groupsOf(halves[0]);
  const tail = groupsOf(halves[1]);
  // An embedded IPv4 tail fills the last two groups, past the /64.
  const width = (groups: string[]) =>
    groups.reduce((total, group) => total + (group.includes(".") ? 2 : 1), 0);
  const missing = 8 - width(head) - width(tail);
  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return lower;
  }
  const groups = [
    ...head,
    ...new Array<string>(Math.max(missing, 0)).fill("0"),
    ...tail,
  ];
  const prefix = groups.slice(0, 4);
  if (!prefix.every((group) => HEXTET_REGEX.test(group))) {
    return lower;
  }
  return `${prefix.map((group) => Number.parseInt(group, 16).toString(16)).join(":")}::/64`;
};

export const addressKey = (request: Request): `ip:${string}` =>
  `ip:${addressBucket(request.headers.get("cf-connecting-ip") ?? "unknown")}`;

const addressIdentity = (
  request: Request
): Extract<EdgeIdentity, { source: "address" }> => ({
  key: addressKey(request),
  source: "address",
});

const audienceFor = (request: Request, host: string): string => {
  const resources = workosResourcesFor(`https://${host}`);
  return isMcpPathname(new URL(request.url).pathname)
    ? resources.mcp
    : resources.api;
};

type OwnerLookup =
  | { kind: "owner"; userId: string }
  | { kind: "unknown" }
  | { kind: "unavailable" };

const ownerFrom = (userId: unknown): OwnerLookup =>
  typeof userId === "string" && userId
    ? { kind: "owner", userId }
    : { kind: "unknown" };

const withinLookupTimeout = <T>(promise: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("edge identity lookup timed out"));
    }, LOOKUP_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
};

/**
 * The credential's owner, from the backend, which checks it against D1 as it
 * will check the request.
 */
const lookupOwner = async (
  backend: BackendEdge,
  lookup: EdgeIdentityLookup
): Promise<OwnerLookup> =>
  ownerFrom(await withinLookupTimeout(backend.identity(lookup)));

const readCachedOwner = async (
  env: EdgeIdentityEnv,
  cacheKey: string
): Promise<OwnerLookup> => {
  const cached = await env.EDGE_IDENTITY?.get(cacheKey).catch(() => null);
  if (typeof cached !== "string") {
    return { kind: "unavailable" };
  }
  return cached ? { kind: "owner", userId: cached } : { kind: "unknown" };
};

const lookupAndCacheOwner = async (
  env: EdgeIdentityEnv,
  backend: BackendEdge,
  ctx: Pick<ExecutionContext, "waitUntil">,
  cacheKey: string,
  lookup: EdgeIdentityLookup
): Promise<OwnerLookup> => {
  const owner = await lookupOwner(backend, lookup).catch(
    (): OwnerLookup => ({ kind: "unavailable" })
  );
  if (owner.kind !== "unavailable" && env.EDGE_IDENTITY) {
    ctx.waitUntil(
      env.EDGE_IDENTITY.put(
        cacheKey,
        owner.kind === "owner" ? owner.userId : "",
        {
          expirationTtl:
            owner.kind === "owner"
              ? EDGE_IDENTITY_KNOWN_TTL_SECONDS
              : EDGE_IDENTITY_UNKNOWN_TTL_SECONDS,
        }
      ).catch(() => undefined)
    );
  }
  return owner;
};

export const resolveEdgeIdentity = async (
  request: Request,
  env: EdgeIdentityEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: EdgeIdentityDeps = {}
): Promise<EdgeIdentity> => {
  const verifyToken = deps.verifyToken ?? verifyWorkosConnectTokenSignature;
  const token = parseBearer(request.headers.get("authorization"));
  const backend = env.BACKEND;
  if (!(token && backend)) {
    return addressIdentity(request);
  }

  const credentialKind = bearerCredentialKind(token);
  if (credentialKind === "api_key") {
    const tokenHash = await sha256Hex(token);
    const cacheKey = edgeIdentityKeyForToken(tokenHash);
    let owner = await readCachedOwner(env, cacheKey);
    let charge: "charged" | "refused" | "uncharged" = "uncharged";
    if (owner.kind === "unavailable") {
      charge = (await deps.chargeLookup?.()) ?? "uncharged";
      if (charge === "refused") {
        return { ...addressIdentity(request), lookup: "refused" };
      }
      owner = await lookupAndCacheOwner(env, backend, ctx, cacheKey, {
        apiKey: token,
      });
    }
    if (owner.kind === "owner") {
      return { key: `user:${owner.userId}`, source: "api_key" };
    }
    return charge === "charged"
      ? { ...addressIdentity(request), lookup: "charged" }
      : addressIdentity(request);
  }

  if (
    !(
      credentialKind === "workos_connect" &&
      env.WORKOS_AUTHKIT_DOMAIN &&
      env.API_PUBLIC_HOST
    )
  ) {
    return addressIdentity(request);
  }
  const principal = await verifyToken(token, {
    issuer: env.WORKOS_AUTHKIT_DOMAIN,
    audience: audienceFor(request, env.API_PUBLIC_HOST),
  });
  if (!principal) {
    return addressIdentity(request);
  }
  const { workosUserId } = principal;
  const cacheKey = edgeIdentityKeyForWorkosUser(workosUserId);
  let owner = await readCachedOwner(env, cacheKey);
  if (owner.kind === "unavailable") {
    owner = await lookupAndCacheOwner(env, backend, ctx, cacheKey, {
      workosUserId,
    });
  }
  return owner.kind === "owner"
    ? { key: `user:${owner.userId}`, source: "oauth" }
    : { key: `workos:${workosUserId}`, source: "oauth" };
};
