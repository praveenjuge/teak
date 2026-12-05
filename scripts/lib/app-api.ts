import { appApiPath } from "@teak/convex/shared/appApiContract";
import {
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
  type OptionalRestArgs,
} from "convex/server";
import {
  ConvexError,
  convexToJson,
  type JSONValue,
  jsonToConvex,
  type Value,
} from "convex/values";

// teak-api's app API (`POST <apiOrigin>/app/<module>/<name>`), called as a
// signed-in user, answering as the Convex client answered: the same function
// references the web app calls (apps/web/src/lib/appApi.ts), Convex's JSON
// encoding, and a ConvexError for an app error with data. Scripts and the
// E2E specs use it to read and write an account on the local stack.

type Kind = "query" | "mutation" | "action";

export interface AppApiClient {
  action: <F extends FunctionReference<"action">>(
    fn: F,
    ...args: OptionalRestArgs<F>
  ) => Promise<FunctionReturnType<F>>;
  mutation: <F extends FunctionReference<"mutation">>(
    fn: F,
    ...args: OptionalRestArgs<F>
  ) => Promise<FunctionReturnType<F>>;
  query: <F extends FunctionReference<"query">>(
    fn: F,
    ...args: OptionalRestArgs<F>
  ) => Promise<FunctionReturnType<F>>;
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
  const call = async (fn: FunctionReference<Kind>, args: unknown) => {
    const name = getFunctionName(fn) as Parameters<typeof appApiPath>[0];
    // The local stack's own API origin and a path from the fixed list.
    // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
    const response = await fetch(`${base}${appApiPath(name)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(convexToJson((args ?? {}) as Value)),
    });
    const body = (await response.json()) as JSONValue;
    if (response.ok) {
      return jsonToConvex(body);
    }
    const failure = body as { data?: JSONValue; error?: string };
    if (failure.data !== undefined && failure.data !== null) {
      throw new ConvexError(jsonToConvex(failure.data));
    }
    throw new Error(failure.error ?? `${name} answered ${response.status}`);
  };
  return {
    action: (fn, ...args) => call(fn, args[0]),
    mutation: (fn, ...args) => call(fn, args[0]),
    query: (fn, ...args) => call(fn, args[0]),
  } as AppApiClient;
};
