import { SAFE_FETCH_MAX_DURATION_MS } from "@teak/shared/files/ssrf";
import type { Effect } from "effect";
import { runOpEffect } from "../opFailure";
import {
  CONTAINER_START_ALLOWANCE_MS,
  type ContainerError,
  containerPoolSize,
  poolPost,
} from "./containerPool";

export interface LinkFetcherEnv {
  LINK_FETCHER?: DurableObjectNamespace;
  LINK_FETCHER_INSTANCES?: string;
}

/** Posts JSON to the link fetcher. `timeoutMs` covers reading the response. */
export const fetcherPost = (
  env: LinkFetcherEnv,
  path: string,
  body: unknown,
  random: () => number = Math.random,
  timeoutMs = SAFE_FETCH_MAX_DURATION_MS + CONTAINER_START_ALLOWANCE_MS
): Effect.Effect<Response, ContainerError> =>
  poolPost(
    {
      host: "fetcher",
      namespace: env.LINK_FETCHER,
      reasonPrefix: "fetcher_",
      size: containerPoolSize(env.LINK_FETCHER_INSTANCES),
    },
    {
      body: () =>
        Promise.resolve({
          body: JSON.stringify(body),
          contentType: "application/json",
        }),
      path,
      timeoutMs,
    },
    random
  );

/** `fetcherPost` for async code, throwing what it threw before. */
export const postToFetcher = (
  env: LinkFetcherEnv,
  path: string,
  body: unknown,
  random: () => number = Math.random,
  timeoutMs = SAFE_FETCH_MAX_DURATION_MS + CONTAINER_START_ALLOWANCE_MS
): Promise<Response> =>
  runOpEffect(fetcherPost(env, path, body, random, timeoutMs));
