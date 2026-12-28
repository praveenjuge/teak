import type { V1Caller, V1Refusal } from "./v1Caller";
import type { WorkosResource } from "./workosConnectTokens";

// What the edge proxy (src/edge) settled about a request before it handed it
// to the backend, in the same Worker invocation: which of its limits it
// charged, and the caller it authorized. The backend reads it instead of
// checking the credential again; it still charges the caller's own, exact
// limit (src/backend/auth/rateLimits.ts). Nothing a client
// sends can set it: it travels beside the request object, never in a header.

export type EdgeCharge =
  | "owner"
  /** The unknown-credential limit, by address: the credential didn't check out. */
  | "unknown_credential";

export interface EdgeHandoff {
  auth?: { resource: WorkosResource; result: V1Caller | V1Refusal };
  charge: EdgeCharge | null;
}

const handoffs = new WeakMap<Request, EdgeHandoff>();

export const handOff = (request: Request, handoff: EdgeHandoff): void => {
  handoffs.set(request, handoff);
};

export const edgeHandoffFor = (request: Request): EdgeHandoff | null =>
  handoffs.get(request) ?? null;

export const handedOffCaller = (
  handoff: EdgeHandoff | null,
  resource: WorkosResource
): V1Caller | V1Refusal | null =>
  handoff?.auth?.resource === resource ? handoff.auth.result : null;
