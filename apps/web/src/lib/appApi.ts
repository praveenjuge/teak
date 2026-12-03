import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  appApiPath,
} from "@teak/convex/shared/appApiContract";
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

let onSessionRejected: () => void = () => undefined;

/**
 * Called when the backend refuses the session even with a fresh token, so
 * the app can ask the person to sign in again instead of failing every read.
 */
export const setAppApiSessionRejectedHandler = (handler: () => void) => {
  onSessionRejected = handler;
};

const isAppApiFunction = (name: string): name is AppApiFunctionName =>
  Object.hasOwn(APP_API_FUNCTIONS, name);

/** Only the functions the app API lists get a URL, on the app API's origin. */
const appApiUrl = (origin: string, name: string): string => {
  if (!isAppApiFunction(name)) {
    throw new Error(`${name} isn't an app API function`);
  }
  return new URL(appApiPath(name), origin).toString();
};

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

const post = (
  url: string,
  body: string,
  token: string | null,
  signal?: AbortSignal
) =>
  fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body,
    signal,
  });

/** How a call can be stopped, such as a write that waited too long. */
export interface CallOptions {
  signal?: AbortSignal;
}

// The function each failure came from, so a screen's error boundary can
// catch failures of its own read (Convex put the name in the message).
const failedFunctions = new WeakMap<object, string>();

/** The app function a failure from `callAppFunction` came from. */
export const failedFunctionOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null
    ? failedFunctions.get(error)
    : undefined;

/** Runs one app function and returns its result. */
export function callAppFunction<Fn extends AppFunction>(
  fn: Fn,
  ...args: OptionalRestArgs<Fn>
): Promise<FunctionReturnType<Fn>>;
export function callAppFunction<Result = unknown>(
  fn: string,
  args?: Record<string, unknown>,
  options?: CallOptions
): Promise<Result>;
export async function callAppFunction(
  fn: AppFunction | string,
  args: Record<string, unknown> = {},
  { signal }: CallOptions = {}
): Promise<unknown> {
  const name = functionNameOf(fn);
  try {
    return await run(name, args, signal);
  } catch (error) {
    if (error instanceof Error) {
      failedFunctions.set(error, name);
    }
    throw error;
  }
}

/** The function's URL and body, on the app API's origin. */
const requestFor = (name: string, args: Record<string, unknown>) => {
  const origin = appApiOrigin();
  if (!origin) {
    throw new Error("Missing VITE_PUBLIC_CONVEX_SITE_URL (run: bun run setup)");
  }
  return {
    url: appApiUrl(origin, name),
    body: JSON.stringify(convexToJson(args as Value)),
  };
};

const resultOf = async (response: Response): Promise<unknown> => {
  if (!response.ok) {
    throw failureOf(response.status, await readErrorBody(response));
  }
  return jsonToConvex((await response.json()) as JSONValue);
};

async function run(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
): Promise<unknown> {
  const { url, body } = requestFor(name, args);
  const source = await currentTokenSource();
  const token = await source({ forceRefresh: false });
  let response = await post(url, body, token, signal);
  // An access token can expire between asking for it and using it.
  if (response.status === 401 && token) {
    response = await post(
      url,
      body,
      await source({ forceRefresh: true }),
      signal
    );
    if (response.status === 401) {
      onSessionRejected();
    }
  }
  return await resultOf(response);
}

/**
 * Runs one app function from the server, as the visitor (`token`) or signed
 * out (`null`), such as for a page's first render. It never refreshes the
 * token: a refused one just fails, and the browser reads again.
 */
export function callAppFunctionAs<Fn extends AppFunction>(
  token: string | null,
  fn: Fn,
  ...args: OptionalRestArgs<Fn>
): Promise<FunctionReturnType<Fn>>;
export async function callAppFunctionAs(
  token: string | null,
  fn: AppFunction,
  args: Record<string, unknown> = {}
): Promise<unknown> {
  const { url, body } = requestFor(functionNameOf(fn), args);
  return await resultOf(await post(url, body, token));
}
