import { AppError } from "@teak/shared/appError";
import {
  type PublicApiOperationId,
  publicApiOperationSpec,
  publicApiPath,
} from "@teak/shared/publicApiContract";
import { TEAK_CLIENT_HEADER } from "@teak/shared/publicApiHeaders";
import type { V1Input, V1Result } from "@teak/shared/publicApiOperations";
import type { Value } from "@teak/shared/wireValue";
import { appApiBase } from "./public-env";

/**
 * The web app's one way to the backend: a public API (`/v1`) operation by
 * its ID (`packages/shared/publicApiContract.ts`), typed from the OpenAPI
 * document (`packages/shared/publicApiOperations.ts`) and signed in with the
 * AuthKit session. It answers with the operation's result, or fails: a
 * refusal arrives as an `AppError` with its code, anything else as a plain
 * `Error`.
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

/** How a call can be stopped, such as a write that waited too long. */
export interface CallOptions {
  signal?: AbortSignal;
}

// The operation each failure came from, so a screen's error boundary can
// catch failures of its own read.
const failedFunctions = new WeakMap<object, string>();

/** The operation a failure from `callV1` came from. */
export const failedFunctionOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null
    ? failedFunctions.get(error)
    : undefined;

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

const initFor = (
  request: { body?: string; method: string },
  token: string | null,
  signal?: AbortSignal
): RequestInit => ({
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

const send = (
  request: { body?: string; method: string; url: string },
  token: string | null,
  signal?: AbortSignal
) => fetch(request.url, initFor(request, token, signal));

/**
 * How the Worker reaches `/v1` while it renders a page: as the visitor
 * (`token`, from the request's session) and over its own `fetch` (the Core
 * Worker's service binding). Set once by the Worker entry (`server.ts`); the
 * browser never sets it.
 */
export interface WorkerTransport {
  fetch: (request: Request) => Promise<Response>;
  token: () => Promise<string | null>;
}

let workerTransport: WorkerTransport | null = null;

export const setWorkerTransport = (transport: WorkerTransport | null) => {
  workerTransport = transport;
};

/**
 * A call from the Worker, as the visitor, or signed out when they aren't
 * signed in (`getAuthConfig` needs no session). It never refreshes the token.
 */
const callFromWorker = async (
  transport: WorkerTransport,
  request: ReturnType<typeof v1RequestFor>
): Promise<unknown> =>
  await v1ResultOf(
    await transport.fetch(
      new Request(request.url, initFor(request, await transport.token()))
    )
  );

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
    if (workerTransport) {
      return (await callFromWorker(workerTransport, request)) as V1Result<Id>;
    }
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
