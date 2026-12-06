import {
  parseTeakApiEdgeIdentityLookup,
  type TeakApiEdgeIdentityLookup,
} from "@teak/files-protocol";
import { drizzle } from "drizzle-orm/d1";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { resolveConnectOwner } from "./connect";
import { usableKeyOwner } from "./v1Caller";

// The Core Worker's edge proxy rate-limits each API and MCP request by its
// owner, and asks here who that is (`EdgeRouter.identity`, over the
// `TEAK_API_EDGE` service binding). The answer is the owner teak-api itself
// would take the credential for: an API key checked as `/v1` checks it, a
// verified WorkOS token's user as a Connect token's owner is found. It is
// read-only, and identity for limiting only: the request is still
// authenticated when it arrives.

/** The Teak user ID behind an edge lookup, or null when there is none. */
export const resolveEdgeIdentity = async (
  env: Env,
  lookup: TeakApiEdgeIdentityLookup | unknown
): Promise<string | null> => {
  const credential = parseTeakApiEdgeIdentityLookup(lookup);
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
