import type { WorkosResource } from "@teak/shared/workosConnectTokens";
import type { V1Caller, V1Refusal } from "./v1Caller";

// What the edge proxy (src/edge) settled about a request before it handed it
// to the backend, in the same Worker invocation: which of its limits it
// charged, and the caller it authorized. The backend reads it instead of
// checking the credential again; it still charges the caller's own, exact
// limit (src/backend/auth/rateLimits.ts). Nothing a client
// sends can set it: it travels beside the request object, never in a header.

export type EdgeCharge =
  /** The caller's own limit (`API_REQUEST_LIMITER`, by Teak user). */
  | "owner"
  /** The unknown-credential limit, by address: the credential didn't check out. */
  | "unknown_credential";

export interface EdgeHandoff {
  /** The caller `authorizeV1` found for `resource`, or its refusal. */
  auth?: { resource: WorkosResource; result: V1Caller | V1Refusal };
  /** The limit the edge charged; null when it charged none of them. */
  charge: EdgeCharge | null;
}

const handoffs = new WeakMap<Request, EdgeHandoff>();

/** Hands `handoff` to the backend with `request`, before the backend app runs. */
export const handOff = (request: Request, handoff: EdgeHandoff): void => {
  handoffs.set(request, handoff);
};

/** What the edge settled about `request`, or null when it settled nothing. */
export const edgeHandoffFor = (request: Request): EdgeHandoff | null =>
  handoffs.get(request) ?? null;

/** The caller the edge authorized for `resource`, when it did. */
export const handedOffCaller = (
  handoff: EdgeHandoff | null,
  resource: WorkosResource
): V1Caller | V1Refusal | null =>
  handoff?.auth?.resource === resource ? handoff.auth.result : null;
