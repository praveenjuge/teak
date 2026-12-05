import {
  CONNECT_CONSENT_ID,
  WORKOS_SESSION_CURSOR,
  WORKOS_SESSION_ID,
} from "@teak/convex/shared/workosIds";
import { edgeIdentityKeyForWorkosUser } from "@teak/files-protocol";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { users, workosConsents } from "../../global/schema";
import { paginationOpts } from "../../reads/appApi";
import {
  deleteAuthorizedApp,
  isWorkosApiConfigured,
  listAuthorizedAppsPage,
  listWorkosSessions,
  revokeWorkosSession,
  type WorkosSession,
} from "../../workos/api";
import { refuse } from "../context";
import { insertDispatch } from "../outbox";
import { spendLimit } from "../rateLimits";
import { newDocumentId } from "../store";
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

/** `requireDeviceUser`: the signed-in owner the device actions act for. */
const deviceUser = (ctx: AccountContext) => {
  if (!(ctx.session && ctx.teakUserId)) {
    throw failure("Please sign in again.");
  }
  if (!isWorkosApiConfigured(ctx.env)) {
    throw failure("Device service is unavailable. Please try again.");
  }
  return {
    sessionId: ctx.session.sessionId,
    teakUserId: ctx.teakUserId,
    workosUserId: ctx.session.workosUserId,
  };
};

/** `chargeWorkosRequest`. */
const chargeWorkos = async (ctx: AccountContext, teakUserId: string) => {
  const limit = await ctx.vault((w) =>
    spendLimit(w, "workosSessionRequests", { key: teakUserId })
  );
  if (!limit.ok) {
    throw refuse("RATE_LIMITED", "Too many requests", {
      retryAt: ctx.now + limit.retryAfter,
    });
  }
};

const MAX_SESSION_PAGES = 20;
// Leaves room in the per-minute WorkOS budget for the list pages.
const MAX_OTHER_SESSION_REVOKES = 20;

const revokeOne = async (ctx: AccountContext, sessionId: string) => {
  if (!WORKOS_SESSION_ID.test(sessionId)) {
    throw failure("Invalid device session.");
  }
  const user = deviceUser(ctx);
  if (sessionId === user.sessionId) {
    await chargeWorkos(ctx, user.teakUserId);
    await revokeWorkosSession(ctx.env, sessionId);
    return;
  }
  let after: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < MAX_SESSION_PAGES; page++) {
    await chargeWorkos(ctx, user.teakUserId);
    const result = await listWorkosSessions(ctx.env, user.workosUserId, {
      limit: 100,
      after,
    });
    const target = result.sessions.find((session) => session.id === sessionId);
    if (target) {
      if (!isLiveSession(target, Date.now())) {
        return;
      }
      await chargeWorkos(ctx, user.teakUserId);
      await revokeWorkosSession(ctx.env, sessionId);
      return;
    }
    const next = result.after;
    if (!next) {
      throw failure("Device session was not found.");
    }
    if (seen.has(next)) {
      throw failure("Device service returned an invalid page.");
    }
    seen.add(next);
    after = next;
  }
  throw failure("Could not verify this device. Please contact support.");
};

const revokeOthers = async (ctx: AccountContext) => {
  const user = deviceUser(ctx);
  const others: string[] = [];
  let after: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < MAX_SESSION_PAGES; page++) {
    await chargeWorkos(ctx, user.teakUserId);
    const result = await listWorkosSessions(ctx.env, user.workosUserId, {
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
      throw failure("Device service returned an invalid page.");
    }
    seen.add(next);
    after = next;
  }
  let revokedCount = 0;
  for (const sessionId of others.slice(0, MAX_OTHER_SESSION_REVOKES)) {
    await chargeWorkos(ctx, user.teakUserId);
    await revokeWorkosSession(ctx.env, sessionId);
    revokedCount += 1;
  }
  return {
    revokedCount,
    hasMore: others.length > MAX_OTHER_SESSION_REVOKES,
  };
};

// Connected apps -------------------------------------------------------------

const MAX_APP_PAGES = 20;
const WORKOS_APP_TIMEOUT_MS = 10_000;

const consentRows = (ctx: Pick<AccountContext, "global">, consentId: string) =>
  ctx.global
    .select()
    .from(workosConsents)
    .where(eq(workosConsents.consentId, consentId))
    .limit(2);

/** `findApp`: the WorkOS app the user authorized for a client. */
const findApp = async (
  ctx: AccountContext,
  workosUserId: string,
  clientId: string
) => {
  let after: string | undefined;
  let found: string | undefined;
  for (let page = 0; page < MAX_APP_PAGES; page++) {
    const result = await listAuthorizedAppsPage(ctx.env, workosUserId, {
      after,
      limit: 100,
      timeoutMs: WORKOS_APP_TIMEOUT_MS,
    });
    if (!result) {
      throw new Error("Provider application lookup unavailable");
    }
    for (const app of result.apps) {
      if (app.clientId === clientId) {
        if (found && found !== app.id) {
          throw new Error("Ambiguous provider application");
        }
        found = app.id;
      }
    }
    if (!result.after) {
      return found;
    }
    after = result.after;
  }
  throw new Error("Provider application pagination limit");
};

/**
 * `applicationDisconnect.check`: whether the consent may be disconnected by
 * this WorkOS user and app, and whose it is.
 */
export const checkConsent = async (
  ctx: Pick<AccountContext, "global">,
  principal: { clientId: string; consentId: string; workosUserId: string }
): Promise<
  | { status: "denied" }
  | { status: "revoked" }
  | { status: "ok"; userId: string }
> => {
  const consents = await consentRows(ctx, principal.consentId);
  const [known] = consents;
  if (
    consents.length > 1 ||
    (known &&
      (known.workosUserId !== principal.workosUserId ||
        known.clientId !== principal.clientId))
  ) {
    return { status: "denied" };
  }
  if (known?.revokedAt !== null && known?.revokedAt !== undefined) {
    return { status: "revoked" };
  }
  if (known) {
    return { status: "ok", userId: known.userId };
  }
  // `resolveOwner` for a Connect principal: one live owner whose stored
  // address is verified.
  const owners = await ctx.global
    .select()
    .from(users)
    .where(eq(users.workosUserId, principal.workosUserId))
    .limit(2);
  const [owner] = owners;
  return owners.length === 1 &&
    owner &&
    owner.deletedAt === null &&
    owner.workosDeletedAt === null &&
    owner.deletionStartedAt === null &&
    owner.emailVerified === true
    ? { status: "ok", userId: owner.teakUserId }
    : { status: "denied" };
};

/**
 * `applicationDisconnect.revoke`: the consent (and every earlier one for the
 * same app) is revoked and its disconnect done.
 */
const recordRevocation = async (
  ctx: AccountContext,
  args: {
    clientId: string;
    consentId: string;
    startedAt: number;
    userId: string;
    workosUserId: string;
  }
) => {
  const now = Date.now();
  const [trigger] = await consentRows(ctx, args.consentId);
  if (trigger) {
    if (trigger.revokedAt === null) {
      await ctx.global
        .update(workosConsents)
        .set({ revokedAt: args.startedAt, disconnectCompletedAt: now })
        .where(eq(workosConsents.id, trigger.id));
    }
  } else {
    await ctx.global.insert(workosConsents).values({
      id: newDocumentId(),
      creationTime: now,
      consentId: args.consentId,
      userId: args.userId,
      workosUserId: args.workosUserId,
      clientId: args.clientId,
      firstSeenAt: args.startedAt,
      lastSeenAt: args.startedAt,
      revokedAt: args.startedAt,
      disconnectCompletedAt: now,
    });
  }
  const siblings = await ctx.global
    .select()
    .from(workosConsents)
    .where(
      and(
        eq(workosConsents.workosUserId, args.workosUserId),
        eq(workosConsents.clientId, args.clientId),
        isNull(workosConsents.disconnectCompletedAt)
      )
    )
    .limit(100);
  for (const sibling of siblings) {
    if (sibling.firstSeenAt > args.startedAt) {
      continue;
    }
    await ctx.global
      .update(workosConsents)
      .set({
        revokedAt: sibling.revokedAt ?? args.startedAt,
        disconnectCompletedAt: now,
      })
      .where(eq(workosConsents.id, sibling.id));
  }
  await ctx.vault((w) =>
    insertDispatch(w, {
      kind: "purgeEdgeIdentity",
      key: "purgeEdgeIdentity",
      keys: [edgeIdentityKeyForWorkosUser(args.workosUserId)],
    })
  );
};

/** `disconnectApplication`: 204 done, 401 refused, 503 WorkOS unavailable. */
export const disconnectApplication = async (
  ctx: AccountContext,
  principal: { clientId: string; consentId: string; workosUserId: string }
): Promise<204 | 401 | 503> => {
  if (!isWorkosApiConfigured(ctx.env)) {
    return 503;
  }
  const checked = await checkConsent(ctx, principal);
  if (checked.status === "denied") {
    return 401;
  }
  if (checked.status === "revoked") {
    return 204;
  }
  const startedAt = Date.now();
  try {
    const appId = await findApp(
      ctx,
      principal.workosUserId,
      principal.clientId
    );
    if (appId) {
      await deleteAuthorizedApp(
        ctx.env,
        principal.workosUserId,
        appId,
        WORKOS_APP_TIMEOUT_MS
      );
    }
  } catch {
    return 503;
  }
  await recordRevocation(ctx, {
    ...principal,
    startedAt,
    userId: checked.userId,
  });
  return 204;
};

export const WORKOS_WRITES: AccountWrites = {
  "securitySessions:listAuthkitSessions": accountWrite(
    z.strictObject({ paginationOpts }),
    async (ctx, { paginationOpts: { cursor, numItems } }) => {
      if (cursor && !WORKOS_SESSION_CURSOR.test(cursor)) {
        throw failure("Invalid device page. Please refresh.");
      }
      const user = deviceUser(ctx);
      await chargeWorkos(ctx, user.teakUserId);
      const result = await listWorkosSessions(ctx.env, user.workosUserId, {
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
    }
  ),
  "securitySessions:revokeAuthkitSession": accountWrite(
    z.strictObject({ sessionId: z.string() }),
    async (ctx, { sessionId }) => {
      deviceUser(ctx);
      await revokeOne(ctx, sessionId);
      return null;
    }
  ),
  "securitySessions:revokeOtherAuthkitSessions": accountWrite(
    z.strictObject({}),
    revokeOthers
  ),
  "workosConsents:disconnectConnection": accountWrite(
    z.strictObject({ consentId: z.string() }),
    async (ctx, { consentId }) => {
      if (
        !(ctx.session && ctx.teakUserId && CONNECT_CONSENT_ID.test(consentId))
      ) {
        throw failure("WorkOS sign-in required");
      }
      const teakUserId = ctx.teakUserId;
      const rows = await consentRows(ctx, consentId);
      const [row] = rows;
      if (
        !(
          rows.length === 1 &&
          row &&
          row.userId === teakUserId &&
          row.workosUserId === ctx.session.workosUserId
        )
      ) {
        throw failure("Connection unavailable");
      }
      const allowed = await ctx.vault((w) =>
        spendLimit(w, "workosDisconnects", { key: teakUserId })
      );
      if (!allowed.ok) {
        throw refuse("RATE_LIMITED", "Too many requests", {
          retryAt: ctx.now + allowed.retryAfter,
        });
      }
      const result = await disconnectApplication(ctx, {
        workosUserId: row.workosUserId,
        clientId: row.clientId,
        consentId,
      });
      if (result !== 204) {
        throw failure("Connection unavailable. Please try again.");
      }
      return null;
    }
  ),
};
