import type {
  FunctionRef,
  FunctionResult,
  OptionalRestArgs,
} from "@teak/shared/appApi";
import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  appApiPath,
} from "@teak/shared/appApiContract";
import { AppError } from "@teak/shared/appError";
import {
  type PublicApiOperationId,
  publicApiOperationSpec,
  publicApiPath,
} from "@teak/shared/publicApiContract";
import { TEAK_CLIENT_HEADER } from "@teak/shared/publicApiHeaders";
import type { V1Input, V1Result } from "@teak/shared/publicApiOperations";
import {
  fromWireJson,
  type JSONValue,
  toWireJson,
  type Value,
} from "@teak/shared/wireValue";
import { appApiBase } from "./public-env";

/**
 * The web app's one way to the backend: `POST /app/<module>/<name>` with
 * the function's arguments, signed in with the AuthKit session
 * (`packages/shared/appApiContract.ts`). It answers with the
 * function's own result, or fails: a function's `AppError` arrives with its
 * data, anything else as a plain `Error`.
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

/** Only the functions the app API lists get a URL, under the app API's base. */
const appApiUrl = (base: string, name: string): string => {
  if (!isAppApiFunction(name)) {
    throw new Error(`${name} isn't an app API function`);
  }
  return `${base}${appApiPath(name)}`;
};

/** A function to run: its reference or its name ("cards:getCard"). */
export type AppFunction = FunctionRef<"query" | "mutation" | "action">;

export const functionNameOf = (fn: AppFunction | string): string =>
  typeof fn === "string" ? fn : fn;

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
    : new AppError(fromWireJson(body.data) as Value);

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
// catch failures of its own read.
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
): Promise<FunctionResult<Fn>>;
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

/** The function's URL and body, under the app API's base. */
const requestFor = (name: string, args: Record<string, unknown>) => {
  const base = appApiBase();
  if (!base) {
    throw new Error("Missing VITE_PUBLIC_API_URL (run: bun run setup)");
  }
  return {
    url: appApiUrl(base, name),
    body: JSON.stringify(toWireJson(args as Value)),
  };
};

const resultOf = async (response: Response): Promise<unknown> => {
  if (!response.ok) {
    throw failureOf(response.status, await readErrorBody(response));
  }
  return fromWireJson((await response.json()) as JSONValue);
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
): Promise<FunctionResult<Fn>>;
export async function callAppFunctionAs(
  token: string | null,
  fn: AppFunction,
  args: Record<string, unknown> = {}
): Promise<unknown> {
  const { url, body } = requestFor(functionNameOf(fn), args);
  return await resultOf(await post(url, body, token));
}

// The public API (`/v1`), the one API the web app is moving onto: the same
// session and token refresh, an operation by its ID
// (`packages/shared/publicApiContract.ts`), typed from the OpenAPI document
// (`packages/shared/publicApiOperations.ts`).

interface V1ErrorBody {
  code?: string;
  error?: string;
  [extra: string]: unknown;
}

/**
 * A refused `/v1` call as the `AppError` screens already read: its `code`,
 * its message, and any other field the answer carries.
 */
const v1FailureOf = (status: number, body: V1ErrorBody): Error => {
  const { code, error, ...extras } = body;
  if (!code) {
    return new Error(error ?? `The request failed (${status})`);
  }
  return new AppError({
    code,
    message: error ?? code,
    status,
    ...(extras as Record<string, Value>),
  });
};

const queryString = (query: object | undefined): string => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined && item !== null) {
        search.append(name, String(item));
      }
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
};

/** An operation's URL, method and body, under the API's base. */
const v1RequestFor = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>
) => {
  const base = appApiBase();
  if (!base) {
    throw new Error("Missing VITE_PUBLIC_API_URL (run: bun run setup)");
  }
  const { method, body: readsBody } = publicApiOperationSpec(operationId);
  const { params, query, body } = input as {
    body?: unknown;
    params?: Record<string, string>;
    query?: object;
  };
  return {
    url: `${base}${publicApiPath(operationId, params)}${queryString(query)}`,
    method,
    body: readsBody ? JSON.stringify(body ?? {}) : undefined,
  };
};

const send = (
  request: { body?: string; method: string; url: string },
  token: string | null,
  signal?: AbortSignal
) =>
  fetch(request.url, {
    method: request.method,
    headers: {
      ...(request.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      [TEAK_CLIENT_HEADER]: "web",
    },
    body: request.body,
    signal,
  });

const v1ResultOf = async (response: Response): Promise<unknown> => {
  if (!response.ok) {
    let body: V1ErrorBody = {};
    try {
      body = (await response.json()) as V1ErrorBody;
    } catch {
      // Not JSON: the status says enough.
    }
    throw v1FailureOf(response.status, body);
  }
  return response.status === 204 ? null : await response.json();
};

/** Runs one `/v1` operation as the signed-in person and returns its answer. */
export async function callV1<Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>,
  { signal }: CallOptions = {}
): Promise<V1Result<Id>> {
  try {
    const request = v1RequestFor(operationId, input);
    const source = await currentTokenSource();
    const token = await source({ forceRefresh: false });
    let response = await send(request, token, signal);
    // An access token can expire between asking for it and using it.
    if (response.status === 401 && token) {
      response = await send(
        request,
        await source({ forceRefresh: true }),
        signal
      );
      if (response.status === 401) {
        onSessionRejected();
      }
    }
    return (await v1ResultOf(response)) as V1Result<Id>;
  } catch (error) {
    if (error instanceof Error) {
      failedFunctions.set(error, operationId);
    }
    throw error;
  }
}

/**
 * Runs one `/v1` operation from the server, as the visitor (`token`), such
 * as for a page's first render. It never refreshes the token.
 */
export const callV1As = async <Id extends PublicApiOperationId>(
  token: string | null,
  operationId: Id,
  input: V1Input<Id>
): Promise<V1Result<Id>> =>
  (await v1ResultOf(
    await send(v1RequestFor(operationId, input), token)
  )) as V1Result<Id>;
