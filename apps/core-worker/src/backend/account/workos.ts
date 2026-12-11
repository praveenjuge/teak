import {
  CONNECT_CONSENT_ID,
  WORKOS_SESSION_CURSOR,
  WORKOS_SESSION_ID,
} from "@teak/shared/workosIds";
import { Effect, Schema } from "effect";
import { asGlobalFailure } from "../../services/globalDatabase";
import { runRejectingAsThrown } from "../background/causeMessage";
import { paginationOpts } from "../reads/appApi";
import {
  authorizedAppFor,
  ignoreNotFound,
  isWorkosApiConfigured,
  type WorkosSession,
  workosCall,
  workosSessions,
} from "../workos/client";
import { refuse } from "../writes/context";
import { spendLimit } from "../writes/rateLimits";
import { newDocumentId } from "../writes/store";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  failure,
} from "./context";

// Settings' signed-in devices (`securitySessions.ts`,
// `workos/sessionDevices.ts`) and connected apps' disconnect
// (`workosConsents.ts`, `workos/applicationDisconnect.ts`): WorkOS calls for
// the signed-in owner, each charged to their `workosSessionRequests` or
// `workosDisconnects` limit in the vault. A disconnect records the consent's
// revocation in D1 `workos_consents`; the edge's purge of the user's MCP
// identity goes through the outbox.

type AgentKind = "browser" | "extension" | "unknown";
type AgentBrowser = "edge" | "firefox" | "chrome" | "safari";
type AgentOs = "ipados" | "ios" | "android" | "macos" | "windows" | "linux";

interface SessionAgent {
  browser?: AgentBrowser;
  kind: AgentKind;
  os?: AgentOs;
}

const AGENT_BROWSERS: [RegExp, AgentBrowser][] = [
  [/Edg\//, "edge"],
  [/Firefox\//, "firefox"],
  [/(?:Chrome|CriOS)\//, "chrome"],
  [/Safari\//, "safari"],
];
const AGENT_SYSTEMS: [RegExp, AgentOs][] = [
  [/iPad/, "ipados"],
  [/iPhone|iPod/, "ios"],
  [/Android/, "android"],
  [/Macintosh|Mac OS X/, "macos"],
  [/Windows/, "windows"],
  [/Linux/, "linux"],
];
const BROWSER_NAMES: Record<AgentBrowser, string> = {
  edge: "Edge",
  firefox: "Firefox",
  chrome: "Chrome",
  safari: "Safari",
};
const SYSTEM_NAMES: Record<AgentOs, string> = {
  ipados: "iPadOS",
  ios: "iOS",
  android: "Android",
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
};

/** `describeSessionAgent`. */
const describeAgent = (agent: string | null): SessionAgent => {
  if (!agent) {
    return { kind: "unknown" };
  }
  if (agent.startsWith("Teak Browser")) {
    return { kind: "extension" };
  }
  const browser = AGENT_BROWSERS.find(([pattern]) => pattern.test(agent))?.[1];
  const os = AGENT_SYSTEMS.find(([pattern]) => pattern.test(agent))?.[1];
  return {
    kind: "browser",
    ...(browser ? { browser } : {}),
    ...(os ? { os } : {}),
  };
};

/** `sessionDisplayName`: the English name older clients show. */
const displayName = (agent: SessionAgent): string => {
  if (agent.kind === "unknown") {
    return "Unknown device";
  }
  if (agent.kind === "extension") {
    return "Teak browser extension";
  }
  const browser = agent.browser ? BROWSER_NAMES[agent.browser] : "Browser";
  return agent.os ? `${browser} on ${SYSTEM_NAMES[agent.os]}` : browser;
};

/** `displaySession`. */
const displaySession = (session: WorkosSession, currentSessionId: string) => {
  const agent = describeAgent(session.userAgent);
  return {
    id: session.id,
    name: displayName(agent),
    agent,
    signedInAt: session.createdAt,
    ...(session.updatedAt !== undefined && session.updatedAt > session.createdAt
      ? { lastActiveAt: session.updatedAt }
      : {}),
    current: session.id === currentSessionId,
  };
};

const isLiveSession = (session: WorkosSession, now: number) =>
  session.status === "active" && session.expiresAt > now;

/** A WorkOS API call threw or rejected. */

/** `requireDeviceUser`: the signed-in owner the device actions act for. */
const deviceUser = (ctx: AccountContext) => {
  if (!(ctx.session && ctx.teakUserId)) {
    return Effect.fail(failure("Please sign in again."));
  }
  if (!isWorkosApiConfigured(ctx.env)) {
    return Effect.fail(
      failure("Device service is unavailable. Please try again.")
    );
  }
  return Effect.succeed({
    sessionId: ctx.session.sessionId,
    teakUserId: ctx.teakUserId,
    workosUserId: ctx.session.workosUserId,
  });
};

/** `chargeWorkosRequest`. */
const chargeWorkos = Effect.fn("workos.charge")(function* (
  ctx: AccountContext,
  teakUserId: string
) {
  const limit = yield* ctx.writing((w) =>
    spendLimit(w, "workosSessionRequests", { key: teakUserId })
  );
  if (!limit.ok) {
    return yield* Effect.fail(
      refuse("RATE_LIMITED", "Too many requests", {
        retryAt: ctx.now + limit.retryAfter,
      })
    );
  }
});

/** `revokeWorkosSession`: a session WorkOS no longer has counts as revoked. */
const revokeWorkosSession = (env: AccountContext["env"], sessionId: string) =>
  ignoreNotFound(
    workosCall(env, (client) =>
      client.userManagement.revokeSession({ sessionId })
    )
  );

const sessionsPage = (
  ctx: AccountContext,
  workosUserId: string,
  page: { after?: string; limit: number }
) => workosSessions(ctx.env, workosUserId, page);

const MAX_SESSION_PAGES = 20;
// Leaves room in the per-minute WorkOS budget for the list pages.
const MAX_OTHER_SESSION_REVOKES = 20;

const revokeOne = Effect.fn("workos.revokeOne")(function* (
  ctx: AccountContext,
  sessionId: string
) {
  if (!WORKOS_SESSION_ID.test(sessionId)) {
    return yield* Effect.fail(failure("Invalid device session."));
  }
  const user = yield* deviceUser(ctx);
  if (sessionId === user.sessionId) {
    yield* chargeWorkos(ctx, user.teakUserId);
    yield* revokeWorkosSession(ctx.env, sessionId);
    return;
  }
  let after: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < MAX_SESSION_PAGES; page++) {
    yield* chargeWorkos(ctx, user.teakUserId);
    const result = yield* sessionsPage(ctx, user.workosUserId, {
      limit: 100,
      after,
    });
    const target = result.sessions.find((session) => session.id === sessionId);
    if (target) {
      if (!isLiveSession(target, Date.now())) {
        return;
      }
      yield* chargeWorkos(ctx, user.teakUserId);
      yield* revokeWorkosSession(ctx.env, sessionId);
      return;
    }
    const next = result.after;
    if (!next) {
      return yield* Effect.fail(failure("Device session was not found."));
    }
    if (seen.has(next)) {
      return yield* Effect.fail(
        failure("Device service returned an invalid page.")
      );
    }
    seen.add(next);
    after = next;
  }
  return yield* Effect.fail(
    failure("Could not verify this device. Please contact support.")
  );
});

const revokeOthers = Effect.fn("workos.revokeOthers")(function* (
  ctx: AccountContext
) {
  const user = yield* deviceUser(ctx);
  const others: string[] = [];
  let after: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < MAX_SESSION_PAGES; page++) {
    yield* chargeWorkos(ctx, user.teakUserId);
    const result = yield* sessionsPage(ctx, user.workosUserId, {
      limit: 100,
      after,
    });
    for (const session of result.sessions) {
      if (isLiveSession(session, Date.now()) && session.id !== user.sessionId) {
        others.push(session.id);
      }
    }
    const next = result.after;
    if (!next) {
      break;
    }
    if (seen.has(next)) {
      return yield* Effect.fail(
        failure("Device service returned an invalid page.")
      );
    }
    seen.add(next);
    after = next;
  }
  let revokedCount = 0;
  for (const sessionId of others.slice(0, MAX_OTHER_SESSION_REVOKES)) {
    yield* chargeWorkos(ctx, user.teakUserId);
    yield* revokeWorkosSession(ctx.env, sessionId);
    revokedCount += 1;
  }
  return {
    revokedCount,
    hasMore: others.length > MAX_OTHER_SESSION_REVOKES,
  };
});

// Connected apps -------------------------------------------------------------

/** The `workos_consents` columns disconnecting reads. */
interface ConsentRow {
  clientId: string;
  firstSeenAt: number;
  id: string;
  revokedAt: number | null;
  userId: string;
  workosUserId: string;
}

const consentColumns = (sql: AccountContext["global"]["sql"]) =>
  sql.literal(
    'id, client_id AS "clientId", first_seen_at AS "firstSeenAt", revoked_at AS "revokedAt", user_id AS "userId", workos_user_id AS "workosUserId"'
  );

const consentRows = (
  ctx: Pick<AccountContext, "global">,
  consentId: string
) => {
  const { sql } = ctx.global;
  return asGlobalFailure(
    sql<ConsentRow>`SELECT ${consentColumns(sql)} FROM workos_consents WHERE consent_id = ${consentId} LIMIT 2`
  );
};

type ConsentCheck =
  | { status: "denied" }
  | { status: "revoked" }
  | { status: "ok"; userId: string };

/**
 * `applicationDisconnect.check`: whether the consent may be disconnected by
 * this WorkOS user and app, and whose it is.
 */
export const consentCheck = Effect.fn("workos.consentCheck")(function* (
  ctx: Pick<AccountContext, "global">,
  principal: { clientId: string; consentId: string; workosUserId: string }
) {
  const consents = yield* consentRows(ctx, principal.consentId);
  const [known] = consents;
  const denied: ConsentCheck = { status: "denied" };
  if (
    consents.length > 1 ||
    (known &&
      (known.workosUserId !== principal.workosUserId ||
        known.clientId !== principal.clientId))
  ) {
    return denied;
  }
  if (known?.revokedAt !== null && known?.revokedAt !== undefined) {
    return { status: "revoked" } as ConsentCheck;
  }
  if (known) {
    return { status: "ok", userId: known.userId } as ConsentCheck;
  }
  // `resolveOwner` for a Connect principal: one live owner whose stored
  // address is verified.
  const { sql } = ctx.global;
  const owners = yield* asGlobalFailure(
    sql<{
      deletedAt: number | null;
      deletionStartedAt: number | null;
      emailVerified: number;
      teakUserId: string;
      workosDeletedAt: number | null;
    }>`SELECT teak_user_id AS "teakUserId", deleted_at AS "deletedAt", workos_deleted_at AS "workosDeletedAt", deletion_started_at AS "deletionStartedAt", email_verified AS "emailVerified" FROM users WHERE workos_user_id = ${principal.workosUserId} LIMIT 2`
  );
  const [owner] = owners;
  return owners.length === 1 &&
    owner &&
    owner.deletedAt === null &&
    owner.workosDeletedAt === null &&
    owner.deletionStartedAt === null &&
    owner.emailVerified === 1
    ? ({ status: "ok", userId: owner.teakUserId } as ConsentCheck)
    : denied;
});

/**
 * `applicationDisconnect.revoke`: the consent (and every earlier one for the
 * same app) is revoked and its disconnect done.
 */
const recordRevocation = Effect.fn("workos.recordRevocation")(function* (
  ctx: Pick<AccountContext, "global">,
  args: {
    clientId: string;
    consentId: string;
    startedAt: number;
    userId: string;
    workosUserId: string;
  }
) {
  const now = Date.now();
  const { sql } = ctx.global;
  const [trigger] = yield* consentRows(ctx, args.consentId);
  if (trigger) {
    if (trigger.revokedAt === null) {
      yield* asGlobalFailure(
        sql`UPDATE workos_consents SET revoked_at = ${args.startedAt}, disconnect_completed_at = ${now} WHERE id = ${trigger.id}`
      );
    }
  } else {
    yield* asGlobalFailure(
      sql`INSERT INTO workos_consents ${sql.insert({
        id: newDocumentId(),
        creation_time: now,
        consent_id: args.consentId,
        user_id: args.userId,
        workos_user_id: args.workosUserId,
        client_id: args.clientId,
        first_seen_at: args.startedAt,
        last_seen_at: args.startedAt,
        revoked_at: args.startedAt,
        disconnect_completed_at: now,
      })}`
    );
  }
  const siblings = yield* asGlobalFailure(
    sql<ConsentRow>`SELECT ${consentColumns(sql)} FROM workos_consents WHERE workos_user_id = ${args.workosUserId} AND client_id = ${args.clientId} AND disconnect_completed_at IS NULL LIMIT 100`
  );
  for (const sibling of siblings) {
    if (sibling.firstSeenAt > args.startedAt) {
      continue;
    }
    yield* asGlobalFailure(
      sql`UPDATE workos_consents SET revoked_at = ${sibling.revokedAt ?? args.startedAt}, disconnect_completed_at = ${now} WHERE id = ${sibling.id}`
    );
  }
});

/** `disconnectApplication`: 204 done, 401 refused, 503 WorkOS unavailable. */
export const applicationDisconnect = Effect.fn("workos.disconnectApplication")(
  function* (
    ctx: AccountContext,
    principal: { clientId: string; consentId: string; workosUserId: string }
  ) {
    if (!isWorkosApiConfigured(ctx.env)) {
      return 503 as const;
    }
    const checked = yield* consentCheck(ctx, principal);
    if (checked.status === "denied") {
      return 401 as const;
    }
    if (checked.status === "revoked") {
      return 204 as const;
    }
    const startedAt = Date.now();
    const unavailable = yield* Effect.gen(function* () {
      const appId = yield* authorizedAppFor(
        ctx.env,
        principal.workosUserId,
        principal.clientId
      );
      if (appId) {
        yield* ignoreNotFound(
          workosCall(ctx.env, (client) =>
            client.userManagement.deleteAuthorizedApplication(
              principal.workosUserId,
              appId
            )
          )
        );
      }
    }).pipe(
      Effect.as(false),
      Effect.catch(() => Effect.succeed(true))
    );
    if (unavailable) {
      return 503 as const;
    }
    yield* recordRevocation(ctx, {
      ...principal,
      startedAt,
      userId: checked.userId,
    });
    return 204 as const;
  }
);

/** `applicationDisconnect` as a Promise. */
export const disconnectApplication = (
  ctx: AccountContext,
  principal: { clientId: string; consentId: string; workosUserId: string }
): Promise<204 | 401 | 503> =>
  runRejectingAsThrown(applicationDisconnect(ctx, principal));

export const WORKOS_WRITES: AccountWrites = {
  "securitySessions:listAuthkitSessions": accountWrite(
    Schema.Struct({ paginationOpts }),
    Effect.fn("workos.listSessions")(function* (
      ctx,
      { paginationOpts: { cursor, numItems } }
    ) {
      if (cursor && !WORKOS_SESSION_CURSOR.test(cursor)) {
        return yield* Effect.fail(
          failure("Invalid device page. Please refresh.")
        );
      }
      const user = yield* deviceUser(ctx);
      yield* chargeWorkos(ctx, user.teakUserId);
      const result = yield* sessionsPage(ctx, user.workosUserId, {
        limit: Math.max(1, Math.min(Math.floor(numItems), 100)),
        after: cursor || undefined,
      });
      const next = result.after ?? "";
      return {
        page: result.sessions
          .filter((session) => isLiveSession(session, Date.now()))
          .map((session) => displaySession(session, user.sessionId)),
        isDone: !next,
        continueCursor: next,
      };
    })
  ),
  "securitySessions:revokeAuthkitSession": accountWrite(
    Schema.Struct({ sessionId: Schema.String }),
    Effect.fn("workos.revokeSession")(function* (ctx, { sessionId }) {
      yield* deviceUser(ctx);
      yield* revokeOne(ctx, sessionId);
      return null;
    })
  ),
  "securitySessions:revokeOtherAuthkitSessions": accountWrite(
    Schema.Struct({}),
    revokeOthers
  ),
  "workosConsents:disconnectConnection": accountWrite(
    Schema.Struct({ consentId: Schema.String }),
    Effect.fn("workos.disconnectConnection")(function* (ctx, { consentId }) {
      if (
        !(ctx.session && ctx.teakUserId && CONNECT_CONSENT_ID.test(consentId))
      ) {
        return yield* Effect.fail(failure("WorkOS sign-in required"));
      }
      const teakUserId = ctx.teakUserId;
      const workosUserId = ctx.session.workosUserId;
      const rows = yield* consentRows(ctx, consentId);
      const [row] = rows;
      if (
        !(
          rows.length === 1 &&
          row &&
          row.userId === teakUserId &&
          row.workosUserId === workosUserId
        )
      ) {
        return yield* Effect.fail(failure("Connection unavailable"));
      }
      const allowed = yield* ctx.writing((w) =>
        spendLimit(w, "workosDisconnects", { key: teakUserId })
      );
      if (!allowed.ok) {
        return yield* Effect.fail(
          refuse("RATE_LIMITED", "Too many requests", {
            retryAt: ctx.now + allowed.retryAfter,
          })
        );
      }
      const result = yield* applicationDisconnect(ctx, {
        workosUserId: row.workosUserId,
        clientId: row.clientId,
        consentId,
      });
      if (result !== 204) {
        return yield* Effect.fail(
          failure("Connection unavailable. Please try again.")
        );
      }
      return null;
    })
  ),
};
