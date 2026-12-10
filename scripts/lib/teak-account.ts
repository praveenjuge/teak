/**
 * A `/v1` call signed in with an AuthKit access token: the answer's JSON, or
 * an Error naming the operation and its status. 204 answers null.
 */
export type V1Call = <T = unknown>(
  method: "DELETE" | "GET" | "PATCH" | "POST",
  path: string,
  body?: unknown
) => Promise<T>;

export const v1Call =
  (apiOrigin: string, accessToken: string): V1Call =>
  async (method, path, body) => {
    // The local stack's own API origin and a fixed `/v1` path.
    // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
    const response = await fetch(`${apiOrigin.replace(/\/$/u, "")}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 204) {
      return null as never;
    }
    const answer = (await response.json().catch(() => null)) as {
      code?: string;
      error?: string;
    } | null;
    if (!response.ok) {
      throw new Error(
        `${method} ${path} answered ${response.status}${
          answer?.code ? ` ${answer.code}` : ""
        }${answer?.error ? `: ${answer.error}` : ""}`
      );
    }
    return answer as never;
  };

interface Bootstrap {
  reason?: string;
  status: "ok" | "verify_email" | "frozen" | "quarantined";
  teakUserId?: string;
}

/**
 * Opens the Teak vault for this WorkOS session the way the web app's first
 * sign-in does, retrying `POST /v1/me/bootstrap` until it answers `ok` (a
 * cold Worker can refuse the first calls). Throws with the bootstrap's last
 * answer when the deadline passes. Runs under Bun and under the e2e CLI's
 * Node.
 */
export const waitForTeakAccount = async (options: {
  accessToken: string;
  apiOrigin: string;
  intervalMs?: number;
  timeoutMs?: number;
}): Promise<{ call: V1Call; teakUserId: string }> => {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const intervalMs = options.intervalMs ?? 1000;
  const call = v1Call(options.apiOrigin, options.accessToken);
  const deadline = Date.now() + timeoutMs;
  let last: string;
  while (true) {
    try {
      const result = await call<Bootstrap>("POST", "/v1/me/bootstrap", {
        platform: "web",
      });
      if (result.status === "ok" && result.teakUserId) {
        return { call, teakUserId: result.teakUserId };
      }
      last =
        result.status === "quarantined"
          ? `quarantined (${result.reason})`
          : result.status;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() + intervalMs >= deadline) {
      throw new Error(
        `No Teak account after ${timeoutMs / 1000} s; the bootstrap last answered ${last}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
};
