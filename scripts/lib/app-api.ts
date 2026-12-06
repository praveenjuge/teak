import type {
  FunctionRef,
  FunctionResult,
  OptionalRestArgs,
} from "@teak/shared/appApi";
import { appApiPath } from "@teak/shared/appApiContract";
import { AppError } from "@teak/shared/appError";
import {
  fromWireJson,
  type JSONValue,
  toWireJson,
  type Value,
} from "@teak/shared/wireValue";

// The backend's app API (`POST <apiOrigin>/app/<module>/<name>`), called as a
// signed-in user: the same function references the web app calls
// (apps/web/src/lib/appApi.ts), the wire JSON encoding, and an AppError for
// an app error with data. Scripts and the
// E2E specs use it to read and write an account on the local stack.

type Kind = "query" | "mutation" | "action";

export interface AppApiClient {
  action: <F extends FunctionRef<"action">>(
    fn: F,
    ...args: OptionalRestArgs<F>
  ) => Promise<FunctionResult<F>>;
  mutation: <F extends FunctionRef<"mutation">>(
    fn: F,
    ...args: OptionalRestArgs<F>
  ) => Promise<FunctionResult<F>>;
  query: <F extends FunctionRef<"query">>(
    fn: F,
    ...args: OptionalRestArgs<F>
  ) => Promise<FunctionResult<F>>;
}

/**
 * The app API at `apiOrigin` (which may carry a path, like the edge's
 * `/api`), signed in with an AuthKit access token.
 */
export const appApiClient = (
  apiOrigin: string,
  accessToken: string
): AppApiClient => {
  const base = apiOrigin.replace(/\/$/u, "");
  const call = async (fn: FunctionRef<Kind>, args: unknown) => {
    const name = fn as Parameters<typeof appApiPath>[0];
    // The local stack's own API origin and a path from the fixed list.
    // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
    const response = await fetch(`${base}${appApiPath(name)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(toWireJson((args ?? {}) as Value)),
    });
    const body = (await response.json()) as JSONValue;
    if (response.ok) {
      return fromWireJson(body);
    }
    const failure = body as { data?: JSONValue; error?: string };
    if (failure.data !== undefined && failure.data !== null) {
      throw new AppError(fromWireJson(failure.data));
    }
    throw new Error(failure.error ?? `${name} answered ${response.status}`);
  };
  return {
    action: (fn, ...args) => call(fn, args[0]),
    mutation: (fn, ...args) => call(fn, args[0]),
    query: (fn, ...args) => call(fn, args[0]),
  } as AppApiClient;
};
