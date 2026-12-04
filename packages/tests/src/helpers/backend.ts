import { appApiPath } from "@teak/convex/shared/appApiContract";
import { readStackState } from "@teak/scripts/lib/stack-state";
import { ConvexHttpClient } from "convex/browser";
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
import { env } from "./env";

// How a spec reads and writes an account behind the app's back: the stack's
// backend, called as the signed-in user. On Convex that is Convex's own
// client; on a teak-api stack (`e2e:stack --teak-api`) it is the app API on
// teak-api, which the web app calls there too, so a spec checks what the app
// wrote where the app wrote it.

type Kind = "query" | "mutation" | "action";

export interface BackendClient {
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

const ROOT = new URL("../../../../", import.meta.url).pathname;

/** Whether this stack's backend is teak-api. */
export const onTeakApi = () => readStackState(ROOT)?.backend === "teak-api";

/** The app API on teak-api, answering as the Convex client answers. */
const appApiClient = (token: string): BackendClient => {
  const call = async (fn: FunctionReference<Kind>, args: unknown) => {
    const name = getFunctionName(fn) as Parameters<typeof appApiPath>[0];
    // The local stack's own API origin and a path from the fixed list.
    // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
    const response = await fetch(new URL(appApiPath(name), env.apiUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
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
  } as BackendClient;
};

/** The stack's backend, signed in with an AuthKit session token. */
export const backendClient = (token: string): BackendClient => {
  if (onTeakApi()) {
    return appApiClient(token);
  }
  const client = new ConvexHttpClient(env.convexUrl);
  client.setAuth(token);
  return client;
};
