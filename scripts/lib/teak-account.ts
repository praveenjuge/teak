import { api } from "@teak/shared/appApi";
import { type AppApiClient, appApiClient } from "./app-api.ts";

/**
 * Opens the Teak vault for this WorkOS session the way the web app's first
 * sign-in does, retrying `workosBootstrap.ensureUserWithSignup` on the backend's app API
 * until it answers `ok` (a cold Worker can refuse the first calls). Throws
 * with the bootstrap's last answer when the deadline passes. Runs under Bun
 * and under the e2e CLI's Node.
 */
export const waitForTeakAccount = async (options: {
  accessToken: string;
  apiOrigin: string;
  intervalMs?: number;
  timeoutMs?: number;
}): Promise<{ client: AppApiClient; teakUserId: string }> => {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const intervalMs = options.intervalMs ?? 1000;
  const client = appApiClient(options.apiOrigin, options.accessToken);
  const deadline = Date.now() + timeoutMs;
  let last: string;
  while (true) {
    try {
      const result = await client.mutation(
        api.workosBootstrap.ensureUserWithSignup,
        {}
      );
      if (result.status === "ok") {
        return { client, teakUserId: result.teakUserId };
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
