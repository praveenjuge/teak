import { SAFE_FETCH_MAX_DURATION_MS } from "@teak/shared/files/ssrf";
import { Effect } from "effect";
import { FETCHER_JOB_HEADER } from "../../fetcher/src/protocol";
import { Containers } from "../services/containers";
import {
  CONTAINER_START_ALLOWANCE_MS,
  type ContainerError,
} from "./containerPool";

export interface LinkFetcherEnv {
  LINK_FETCHER?: DurableObjectNamespace;
  LINK_FETCHER_INSTANCES?: string;
}

const DEFAULT_TIMEOUT_MS =
  SAFE_FETCH_MAX_DURATION_MS + CONTAINER_START_ALLOWANCE_MS;

export const fetcherJson = (
  path: string,
  body: unknown,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Effect.Effect<Response, ContainerError, Containers> =>
  Containers.use((containers) =>
    containers.post("fetcher", {
      body: () => ({
        body: JSON.stringify(body),
        contentType: "application/json",
      }),
      path,
      timeoutMs,
    })
  );

export const fetcherJob = (
  env: LinkFetcherEnv,
  path: string,
  job: unknown,
  body: Uint8Array<ArrayBuffer>,
  timeoutMs: number
): Effect.Effect<Response, ContainerError> =>
  Containers.use((containers) =>
    containers.post("fetcher", {
      body: () => ({ body, contentType: "application/octet-stream" }),
      headers: { [FETCHER_JOB_HEADER]: JSON.stringify(job) },
      path,
      timeoutMs,
    })
  ).pipe(Effect.provide(Containers.layer(env)));

export const discardResponse = (response: Response): Effect.Effect<void> => {
  const { body } = response;
  return body
    ? Effect.ignore(Effect.tryPromise(() => body.cancel()))
    : Effect.void;
};

export const fetcherPost = (
  env: LinkFetcherEnv,
  path: string,
  body: unknown,
  random?: Effect.Effect<number>,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Effect.Effect<Response, ContainerError> =>
  fetcherJson(path, body, timeoutMs).pipe(
    Effect.provide(Containers.layer(env, random))
  );

/**
 * Starts the link fetcher that the next link goes to, and waits for it. An
 * idle one sleeps and takes seconds to start, so opening a Teak app wakes it
 * for the link that may be saved next. A miss costs nothing: the link's own
 * fetch starts it then.
 */
export const wakeLinkFetcher: Effect.Effect<void, never, Containers> =
  Containers.use((containers) =>
    containers.probe("fetcher", "/health", CONTAINER_START_ALLOWANCE_MS)
  ).pipe(
    Effect.flatMap((response) =>
      response?.ok
        ? discardResponse(response)
        : Effect.andThen(
            response ? discardResponse(response) : Effect.void,
            Effect.logWarning("[linkFetcher] not woken").pipe(
              Effect.annotateLogs({ status: response?.status })
            )
          )
    )
  );
