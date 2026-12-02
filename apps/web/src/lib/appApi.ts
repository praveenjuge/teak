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
import { appApiOrigin } from "./public-env";

/**
 * The web app's one way to the backend: `POST /app/<module>/<name>` with
 * the function's arguments, signed in with the AuthKit session
 * (`packages/convex/shared/appApiContract.ts`). It answers with the
 * function's own result, and fails as the Convex client did: a function's
 * `ConvexError` arrives with its data, anything else as a plain `Error`.
 */

/** The session's access token, or null when signed out. */
export type TokenSource = (options: {
  forceRefresh: boolean;
}) => Promise<string | null>;

let tokenSource: TokenSource | null = null;
let tokenSourceReady: (source: TokenSource) => void = () => undefined;
const firstTokenSource = new Promise<TokenSource>((resolve) => {
  tokenSourceReady = resolve;
});

/**
 * Called by the auth provider once AuthKit is up. Requests made before then
 * (a route's prewarm as the page boots) wait for it.
 */
export const setAppApiTokenSource = (source: TokenSource | null) => {
  tokenSource = source;
  if (source) {
    tokenSourceReady(source);
  }
};

const currentTokenSource = (): Promise<TokenSource> | TokenSource =>
  tokenSource ?? firstTokenSource;

/** A function to run: its reference or its name ("cards:getCard"). */
export type AppFunction = FunctionReference<"query" | "mutation" | "action">;

export const functionNameOf = (fn: AppFunction | string): string =>
  typeof fn === "string" ? fn : getFunctionName(fn);

interface AppErrorBody {
  code?: string;
  data?: JSONValue;
  error?: string;
}

const readErrorBody = async (response: Response): Promise<AppErrorBody> => {
  try {
    return (await response.json()) as AppErrorBody;
  } catch {
    return {};
  }
};

const failureOf = (status: number, body: AppErrorBody): Error =>
  body.data === undefined
    ? new Error(body.error ?? `The request failed (${status})`)
    : new ConvexError(jsonToConvex(body.data) as Value);

const post = (url: string, body: string, token: string | null) =>
  fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body,
  });

/** Runs one app function and returns its result. */
export function callAppFunction<Fn extends AppFunction>(
  fn: Fn,
  ...args: OptionalRestArgs<Fn>
): Promise<FunctionReturnType<Fn>>;
export function callAppFunction<Result = unknown>(
  fn: string,
  args?: Record<string, unknown>
): Promise<Result>;
export async function callAppFunction(
  fn: AppFunction | string,
  args: Record<string, unknown> = {}
): Promise<unknown> {
  const origin = appApiOrigin();
  if (!origin) {
    throw new Error("Missing VITE_PUBLIC_CONVEX_SITE_URL (run: bun run setup)");
  }
  const name = functionNameOf(fn);
  const url = `${origin}${appApiPath(name as never)}`;
  const body = JSON.stringify(convexToJson(args as Value));
  const source = await currentTokenSource();
  const token = await source({ forceRefresh: false });
  let response = await post(url, body, token);
  // An access token can expire between asking for it and using it.
  if (response.status === 401 && token) {
    response = await post(url, body, await source({ forceRefresh: true }));
  }
  if (!response.ok) {
    throw failureOf(response.status, await readErrorBody(response));
  }
  return jsonToConvex((await response.json()) as JSONValue);
}
