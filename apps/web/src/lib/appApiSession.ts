import type { PublicApiOperationId } from "@teak/api/contract";
import type { V1Input, V1Result } from "@teak/api/operations";
import { Context, Deferred, Effect } from "effect";
import type { V1Failure } from "./v1Errors";

/**
 * What the app's `/v1` calls share (`appApi.ts` runs them, `appApiClient.ts`
 * sends them): the session's token, the Worker's transport while it renders
 * a page, what to do when the session is refused, and the `AppApi` service
 * itself.
 */

/** The session's access token, or null when signed out. */
export type TokenSource = (options: {
  forceRefresh: boolean;
}) => Effect.Effect<string | null>;
let tokenSource: TokenSource | null = null;
let firstTokenSource = Deferred.makeUnsafe<TokenSource>();
export const currentTokenSource = Effect.suspend(() =>
  tokenSource ? Effect.succeed(tokenSource) : Deferred.await(firstTokenSource)
);

/**
 * Called once the page's session is up (`lib/accessToken.ts`). Requests made before then
 * (a route's prewarm as the page boots) wait for it.
 */
export const setAppApiTokenSource = (source: TokenSource | null) => {
  tokenSource = source;
  if (source) {
    Deferred.doneUnsafe(firstTokenSource, Effect.succeed(source));
  } else {
    firstTokenSource = Deferred.makeUnsafe<TokenSource>();
  }
};

/**
 * The signed-in person's access token, or null when signed out: the live
 * library socket (`lib/liveLibrary.ts`) offers it on each connection.
 */
export const appAccessToken: Effect.Effect<string | null> =
  currentTokenSource.pipe(
    Effect.flatMap((source) => source({ forceRefresh: false }))
  );

/** Asks for a new access token now, for a "Try again" after one failed. */
export const renewAppSession: Effect.Effect<void> = currentTokenSource.pipe(
  Effect.flatMap((source) => source({ forceRefresh: true })),
  Effect.asVoid
);

let onSessionRejected: () => void = () => undefined;

/** Tells the app the backend refused the session (see the setter). */
export const sessionRejected = () => onSessionRejected();

/**
 * Called when the backend refuses the session even with a fresh token, so
 * the app can ask the person to sign in again instead of failing every read.
 */
export const setAppApiSessionRejectedHandler = (handler: () => void) => {
  onSessionRejected = handler;
};

/**
 * How the Worker reaches `/v1` while it renders a page: as the visitor
 * (`token`, from the request's session) and over its own `fetch` (the backend's
 * service binding). Set once by the Worker entry (`server.ts`); the
 * browser never sets it.
 */
export interface WorkerTransport {
  fetch: (request: Request) => Promise<Response>;
  token: () => Promise<string | null>;
}

let workerTransport: WorkerTransport | null = null;

/** The Worker's transport while it renders a page, else null. */
export const currentWorkerTransport = () => workerTransport;

export const setWorkerTransport = (transport: WorkerTransport | null) => {
  workerTransport = transport;
};

/** The same for every try of one write, so a repeated one is done once. */
export const IdempotencyKey = Context.Reference<string | undefined>(
  "@teak/web/IdempotencyKey",
  { defaultValue: () => undefined }
);

export class AppApi extends Context.Service<
  AppApi,
  {
    readonly call: <Id extends PublicApiOperationId>(
      operationId: Id,
      input: V1Input<Id>
    ) => Effect.Effect<V1Result<Id>, V1Failure>;
  }
>()("@teak/web/AppApi") {}
