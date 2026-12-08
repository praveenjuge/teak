import { createTeakClient, type TeakClient } from "teak-sdk";
import { env } from "./env";

// How a spec reads and writes an account behind the app's back: the public
// API (`/v1`), called with the account's AuthKit session token, as the web
// app itself calls it, so a spec checks what the app wrote where the app
// wrote it. Session-only operations (bootstrap, API keys) go through `v1`.

export type BackendClient = TeakClient;

/** The stack's `/v1`, signed in with an AuthKit session token. */
export const backendClient = (token: string): BackendClient =>
  createTeakClient({
    baseUrl: env.apiUrl,
    // A spec's own writes come in bursts; give a busy local Worker time.
    timeoutMs: 30_000,
    tokenProvider: { getAccessToken: async () => token },
    userAgent: "teak-e2e",
  });

export class V1Error extends Error {
  readonly body: unknown;
  readonly status: number;

  constructor(operation: string, status: number, body: unknown) {
    super(`${operation} answered ${status}: ${JSON.stringify(body)}`);
    this.body = body;
    this.status = status;
  }
}

/**
 * One `/v1` call the SDK doesn't make (the session-only operations), as
 * `token`. Answers the JSON body; throws `V1Error` for any other status.
 */
export const v1 = async <T>(
  token: string,
  method: string,
  path: `/v1/${string}`,
  body?: unknown
): Promise<T> => {
  // The origin is the fixed local API; specs pass only literal paths.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(`${env.apiUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const parsed: unknown = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new V1Error(`${method} ${path}`, response.status, parsed);
  }
  return parsed as T;
};
