import { SAFE_FETCH_MAX_DURATION_MS } from "@teak/shared/files/ssrf";
import { Effect } from "effect";
import { FETCHER_JOB_HEADER } from "../../fetcher/src/protocol";
import { runOpEffect } from "../opFailure";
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

/**
 * Posts JSON to the link fetcher (`Containers`). `timeoutMs` covers reading
 * the response.
 */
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

/**
 * Posts a job to the link fetcher (`FETCHER_ARCHIVE_PATH`,
 * `FETCHER_ARTICLE_PATH`): `body` is the page, sent again to each instance
 * tried, and `job` its parameters. `timeoutMs` covers reading the response.
 */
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

/** Leaves a job's response unread: cancels its body, ignoring a failure. */
export const discardResponse = (response: Response): Effect.Effect<void> => {
  const { body } = response;
  return body
    ? Effect.promise(() => body.cancel().catch(() => undefined))
    : Effect.void;
};

/** `fetcherJson` with the Containers from `env`. */
export const fetcherPost = (
  env: LinkFetcherEnv,
  path: string,
  body: unknown,
  random: () => number = Math.random,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Effect.Effect<Response, ContainerError> =>
  fetcherJson(path, body, timeoutMs).pipe(
    Effect.provide(Containers.layer(env, random))
  );

/** `fetcherPost` for async code, throwing what it threw before. */
export const postToFetcher = (
  env: LinkFetcherEnv,
  path: string,
  body: unknown,
  random: () => number = Math.random,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<Response> =>
  runOpEffect(fetcherPost(env, path, body, random, timeoutMs));
