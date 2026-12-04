import { readResponseTextWithinLimit } from "@teak/convex/shared/boundedResponse";
import { parseWorkosApiBase } from "@teak/convex/shared/workosApi";
import {
  WORKOS_SESSION_CURSOR,
  WORKOS_SESSION_ID,
} from "@teak/convex/shared/workosIds";

// The few WorkOS Management API endpoints Teak calls (`workos/client.ts`,
// `workos/sessions.ts`, `workos/authorizedApps.ts`), called directly: the
// origin is fixed (production, or a loopback emulator), path IDs are encoded
// and redirects refused, so neither an ID nor a cursor can send the key
// anywhere else.

export interface WorkosEnv {
  WORKOS_API_BASE_URL?: string;
  WORKOS_API_KEY?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 256 * 1024;

export const isWorkosApiConfigured = (env: WorkosEnv) =>
  Boolean(env.WORKOS_API_KEY);

export const workosUserPath = (workosUserId: string, suffix = "") =>
  `/user_management/users/${encodeURIComponent(workosUserId)}${suffix}`;

export const workosRequest = async (
  env: WorkosEnv,
  path: string,
  options: {
    body?: Record<string, string>;
    method?: "DELETE" | "POST";
    query?: Record<string, string | undefined>;
    timeoutMs?: number;
  } = {}
) => {
  if (!env.WORKOS_API_KEY) {
    throw new Error("workos_api_key_missing");
  }
  const url = new URL(path, parseWorkosApiBase(env.WORKOS_API_BASE_URL));
  for (const [name, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(name, value);
    }
  }
  // Workers have no `redirect: "error"`: a redirect is refused here instead.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(url, {
    method: options.method,
    headers: {
      Authorization: `Bearer ${env.WORKOS_API_KEY}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    redirect: "manual",
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`workos_redirect_refused_${response.status}`);
  }
  return response;
};

export interface WorkosSession {
  createdAt: number;
  expiresAt: number;
  id: string;
  status: "active" | "expired" | "revoked";
  updatedAt?: number;
  userAgent: string | null;
}

const STATUSES = new Set(["active", "expired", "revoked"]);

const invalidSession = () =>
  new Error("Device service returned an invalid session.");

const time = (value: unknown) =>
  typeof value === "string" ? Date.parse(value) : Number.NaN;

const parseSession = (value: unknown, workosUserId: string): WorkosSession => {
  const session = value as Record<string, unknown> | null;
  const createdAt = time(session?.created_at);
  const updatedAt = time(session?.updated_at);
  const expiresAt = time(session?.expires_at);
  if (
    session?.user_id !== workosUserId ||
    typeof session.id !== "string" ||
    !WORKOS_SESSION_ID.test(session.id) ||
    typeof session.status !== "string" ||
    !STATUSES.has(session.status) ||
    !Number.isFinite(createdAt) ||
    !Number.isFinite(expiresAt)
  ) {
    throw invalidSession();
  }
  return {
    id: session.id,
    status: session.status as WorkosSession["status"],
    userAgent:
      typeof session.user_agent === "string" ? session.user_agent : null,
    createdAt,
    expiresAt,
    ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
  };
};

/** `listWorkosSessions`: one page of a user's AuthKit sessions, newest first. */
export const listWorkosSessions = async (
  env: WorkosEnv,
  workosUserId: string,
  options: { after?: string; limit: number }
): Promise<{ after: string | null; sessions: WorkosSession[] }> => {
  const response = await workosRequest(
    env,
    workosUserPath(workosUserId, "/sessions"),
    {
      query: {
        limit: String(options.limit),
        after: options.after,
        order: "desc",
      },
    }
  );
  if (!response.ok) {
    throw new Error(`workos_sessions_${response.status}`);
  }
  const body = await readResponseTextWithinLimit(response, MAX_BODY_BYTES);
  if (body === null) {
    throw invalidSession();
  }
  const payload = JSON.parse(body) as {
    data?: unknown;
    list_metadata?: { after?: unknown };
  };
  if (!Array.isArray(payload.data) || payload.data.length > options.limit) {
    throw invalidSession();
  }
  const after = payload.list_metadata?.after;
  if (after !== undefined && after !== null && typeof after !== "string") {
    throw invalidSession();
  }
  if (
    after &&
    (!WORKOS_SESSION_CURSOR.test(after) || after === options.after)
  ) {
    throw new Error("Device service returned an invalid page.");
  }
  return {
    sessions: payload.data.map((session) =>
      parseSession(session, workosUserId)
    ),
    after: after || null,
  };
};

/** `revokeWorkosSession`: a session WorkOS no longer has counts as revoked. */
export const revokeWorkosSession = async (
  env: WorkosEnv,
  sessionId: string
) => {
  const response = await workosRequest(
    env,
    "/user_management/sessions/revoke",
    { method: "POST", body: { session_id: sessionId } }
  );
  if (!(response.ok || response.status === 404)) {
    throw new Error(`workos_session_revoke_${response.status}`);
  }
};

const APP_ID = /^(?:connect_app_|conn_app_)[A-Za-z0-9]+$/;

export interface AuthorizedApp {
  clientId: string | null;
  id: string;
}

const appsPath = (workosUserId: string, appId?: string) =>
  workosUserPath(
    workosUserId,
    `/authorized_applications${appId ? `/${encodeURIComponent(appId)}` : ""}`
  );

/** `listAuthorizedAppsPage`: null when WorkOS has no such user. */
export const listAuthorizedAppsPage = async (
  env: WorkosEnv,
  workosUserId: string,
  options: { after?: string; limit: number; timeoutMs: number }
): Promise<{ after: string | null; apps: AuthorizedApp[] } | null> => {
  const response = await workosRequest(env, appsPath(workosUserId), {
    query: { limit: String(options.limit), after: options.after || undefined },
    timeoutMs: options.timeoutMs,
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`workos_authorized_apps_${response.status}`);
  }
  const body = await readResponseTextWithinLimit(response, MAX_BODY_BYTES);
  if (body === null) {
    throw new Error("workos_authorized_apps_oversized");
  }
  const payload = JSON.parse(body) as {
    data?: { application?: { client_id?: unknown; id?: unknown } }[];
    list_metadata?: { after?: unknown };
  };
  if (!Array.isArray(payload.data) || payload.data.length > options.limit) {
    throw new Error("workos_authorized_apps_invalid");
  }
  const apps = payload.data.map((entry) => {
    const app = entry.application;
    if (!(typeof app?.id === "string" && APP_ID.test(app.id))) {
      throw new Error("workos_authorized_apps_invalid");
    }
    return {
      id: app.id,
      clientId: typeof app.client_id === "string" ? app.client_id : null,
    };
  });
  const next = payload.list_metadata?.after;
  if (next === undefined || next === null || next === "") {
    return { apps, after: null };
  }
  if (
    typeof next !== "string" ||
    next.length > 256 ||
    /[\s\p{Cc}]/u.test(next) ||
    next === options.after
  ) {
    throw new Error("workos_authorized_apps_cursor_invalid");
  }
  return { apps, after: next };
};

/** `deleteAuthorizedApp`: one WorkOS has already forgotten counts as deleted. */
export const deleteAuthorizedApp = async (
  env: WorkosEnv,
  workosUserId: string,
  appId: string,
  timeoutMs: number
): Promise<void> => {
  if (!APP_ID.test(appId)) {
    throw new Error("workos_authorized_apps_invalid");
  }
  const response = await workosRequest(env, appsPath(workosUserId, appId), {
    method: "DELETE",
    timeoutMs,
  });
  if (!(response.ok || response.status === 404)) {
    throw new Error(`workos_authorized_apps_${response.status}`);
  }
};
