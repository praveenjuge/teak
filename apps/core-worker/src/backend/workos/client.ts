import { WORKOS_SESSION_ID } from "@teak/shared/workosIds";
import { NotFoundException, WorkOS } from "@workos-inc/node";
import { readSecret, settings } from "../../services/config";
import { parseWorkosApiBase } from "./workosApi";

// The WorkOS Management API calls Teak makes (Settings' signed-in devices and
// connected apps, account deletion, the hourly failed sign-in report), through
// WorkOS's SDK. The origin is fixed (production, or a loopback emulator); the
// SDK encodes path IDs and refuses redirects, so neither an ID nor a cursor can
// send the key anywhere else. Retries are off: each caller has its own (the
// deletion stage backs off, Settings asks the person to try again).

export interface WorkosEnv {
  WORKOS_API_BASE_URL?: string;
  WORKOS_API_KEY?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;

export const isWorkosApiConfigured = (env: WorkosEnv) =>
  readSecret(env, settings.workosApiKey) !== undefined;

/** `workosClient`: a client for one call, built per call so tests can fake fetch. */
export const workosClient = (
  env: WorkosEnv,
  timeoutMs = DEFAULT_TIMEOUT_MS
) => {
  const apiKey = readSecret(env, settings.workosApiKey);
  if (!apiKey) {
    throw new Error("workos_api_key_missing");
  }
  const base = parseWorkosApiBase(env.WORKOS_API_BASE_URL);
  return new WorkOS(apiKey, {
    apiHostname: base.hostname,
    https: base.protocol === "https:",
    ...(base.port ? { port: Number(base.port) } : {}),
    timeout: timeoutMs,
    maxRetries: 0,
  });
};

/** `ignoreNotFound`: what WorkOS no longer has counts as done. */
export const ignoreNotFound = async (call: Promise<unknown>) => {
  try {
    await call;
  } catch (error) {
    if (!(error instanceof NotFoundException)) {
      throw error;
    }
  }
};

export interface WorkosSession {
  createdAt: number;
  expiresAt: number;
  id: string;
  status: "active" | "expired" | "revoked";
  updatedAt?: number;
  userAgent: string | null;
}

/** `listWorkosSessions`: one page of a user's AuthKit sessions, newest first. */
export const listWorkosSessions = async (
  env: WorkosEnv,
  workosUserId: string,
  options: { after?: string; limit: number }
): Promise<{ after: string | null; sessions: WorkosSession[] }> => {
  const page = await workosClient(env).userManagement.listSessions(
    workosUserId,
    { limit: options.limit, after: options.after, order: "desc" }
  );
  const after = page.listMetadata.after || null;
  if (page.data.length > options.limit || (after && after === options.after)) {
    throw new Error("Device service returned an invalid page.");
  }
  return {
    after,
    sessions: page.data.map((session) => {
      const createdAt = session.createdAt.getTime();
      const expiresAt = session.expiresAt.getTime();
      const updatedAt = session.updatedAt.getTime();
      if (
        session.userId !== workosUserId ||
        !WORKOS_SESSION_ID.test(session.id) ||
        !Number.isFinite(createdAt) ||
        !Number.isFinite(expiresAt)
      ) {
        throw new Error("Device service returned an invalid session.");
      }
      return {
        id: session.id,
        status: session.status as WorkosSession["status"],
        userAgent: session.userAgent ?? null,
        createdAt,
        expiresAt,
        ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
      };
    }),
  };
};
