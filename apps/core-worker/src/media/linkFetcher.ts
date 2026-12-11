import { SAFE_FETCH_MAX_DURATION_MS } from "@teak/shared/files/ssrf";
import { Effect } from "effect";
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
      body: () =>
        Promise.resolve({
          body: JSON.stringify(body),
          contentType: "application/json",
        }),
      path,
      timeoutMs,
    })
  );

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
