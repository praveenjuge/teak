import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const parseWebUrl = (value: string): URL | null => {
  if (!URL.canParse(value)) {
    return null;
  }
  const url = new URL(value);
  return url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
    ? url
    : null;
};

export const fetchWebUrl = (
  url: string,
  init: RequestInit | undefined,
  notWebUrl: () => Error
): Promise<Response> => {
  const target = parseWebUrl(url);
  if (!target) {
    return Effect.runPromise(Effect.fail(notWebUrl()));
  }
  return Effect.runPromise(
    Effect.flatMap(FetchHttpClient.Fetch, (send) =>
      Effect.promise(() => send(target, init))
    )
  );
};
