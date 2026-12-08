import {
  DEFAULT_MINIMUM_APP_VERSIONS,
  parseAppVersion,
} from "@teak/shared/appVersions";
import {
  inboundEmailDomain,
  inboundSaveAddress,
} from "@teak/shared/files/inboundEmail";
import type { Doc } from "@teak/shared/model";
import { OAUTH_SURFACES } from "@teak/shared/oauthSurfaces";
import { subscriptionStatusOf } from "@teak/shared/polarPlans";
import { CONNECT_CONSENT_ID, WORKOS_CLIENT_ID } from "@teak/shared/workosIds";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { listApiKeys } from "../../global/apiKeys";
import { inboundEmailSettings, workosConsents } from "../../global/schema";
import { vaultSetups } from "../../vault/schema";
import { type AppReads, appRead, paginationOpts } from "../appApi";
import type { ReadContext } from "../context";
import { documentsFrom } from "../documents";
import { decodePageCursor, lastPage, nextPage } from "../pagination";
import {
  accountEnv,
  billingDisabled,
  readAccountLocale,
  readCardAllowance,
  readCardEntitlement,
  readCurrentSubscription,
  readFreeCardAllowance,
  readOwnerRow,
  sessionProfile,
} from "./profile";

// The account's reads: sign-in and plan (`auth.ts`, `billing.ts`), language
// (`settings/preferences.ts`), Save by email (`inbound/settings.ts`), apps
// connected through WorkOS Connect (`workosConsents.ts`) and the sample
// cards' setup (`card/vaultSetup.ts`).

type ConsentDoc = Doc<"workosConsents">;

/** `minimumAppVersionOr`: a configured version, or the default. */
const minimumVersion = (raw: string | undefined, fallback: string) => {
  const value = raw?.trim();
  return value && parseAppVersion(value) ? value : fallback;
};

/** `readWorkosConnectClients`: each surface's client; throws when one is missing. */
const connectClients = (ctx: Pick<ReadContext, "env">) => {
  const { env } = ctx;
  const configured: Record<string, string | undefined> = {
    cli: env.WORKOS_CONNECT_CLI_CLIENT_ID,
    raycast: env.WORKOS_CONNECT_RAYCAST_CLIENT_ID,
    chrome: env.WORKOS_CONNECT_CHROME_CLIENT_ID,
    firefox: env.WORKOS_CONNECT_FIREFOX_CLIENT_ID,
  };
  return OAUTH_SURFACES.map((surface) => {
    const clientId = configured[surface];
    if (!(clientId && WORKOS_CLIENT_ID.test(clientId))) {
      throw new Error(
        `Missing or invalid WorkOS Connect client for ${surface}.`
      );
    }
    return [surface, clientId] as const;
  });
};

const CONNECTION_NAMES: Record<string, string> = {
  cli: "Teak CLI",
  raycast: "Raycast",
  chrome: "Chrome extension",
  firefox: "Firefox extension",
};

/** Where a page of connections stopped: the last row's index key. */
type ConsentPosition = [firstSeenAt: number, creationTime: number, id: string];

const listConnections = async (
  ctx: ReadContext,
  { numItems, cursor }: { cursor: string | null; numItems: number }
) => {
  const { session, teakUserId } = ctx;
  if (!(session && teakUserId)) {
    throw new Error("WorkOS sign-in required");
  }
  if (!Number.isInteger(numItems) || numItems < 1 || numItems > 100) {
    throw new Error("Invalid page size");
  }
  const labels = new Map(
    connectClients(ctx).map(([surface, clientId]) => [
      clientId,
      CONNECTION_NAMES[surface],
    ])
  );
  const start = decodePageCursor<ConsentPosition>(cursor);
  if (start === "end") {
    return lastPage([]);
  }
  const rows = documentsFrom<ConsentDoc>(
    workosConsents,
    await ctx.global
      .select()
      .from(workosConsents)
      .where(
        and(
          eq(workosConsents.userId, teakUserId),
          start
            ? sql`(${workosConsents.firstSeenAt}, ${workosConsents.creationTime}, ${workosConsents.id}) < (${start[0]}, ${start[1]}, ${start[2]})`
            : undefined
        )
      )
      .orderBy(
        desc(workosConsents.firstSeenAt),
        desc(workosConsents.creationTime),
        desc(workosConsents.id)
      )
      .limit(numItems)
      .values()
  );
  const page = rows
    .filter(
      (row) =>
        row.revokedAt === undefined &&
        row.workosUserId === session.workosUserId &&
        CONNECT_CONSENT_ID.test(row.consentId) &&
        row.clientId.length > 0 &&
        row.clientId.length <= 2048
    )
    .map((row) => ({
      consentId: row.consentId,
      clientId: row.clientId,
      name: labels.get(row.clientId) ?? "External app",
      connectedAt: row.firstSeenAt,
      lastUsedAt: row.lastSeenAt,
    }));
  const last = rows.at(-1);
  // A full page may have more after it.
  return last && rows.length >= numItems
    ? nextPage(page, [last.firstSeenAt, last._creationTime, last._id])
    : lastPage(page);
};

/** `inbound/settings:getMine`, for a signed-in caller. */
const inboundSettings = async (ctx: ReadContext, userId: string) => {
  const owner = await readOwnerRow(ctx, userId);
  if (
    !owner ||
    owner.deletedAt !== undefined ||
    owner.workosDeletedAt !== undefined
  ) {
    return null;
  }
  const rows = await ctx.global
    .select({
      enabled: inboundEmailSettings.enabled,
      lastReceivedAt: inboundEmailSettings.lastReceivedAt,
    })
    .from(inboundEmailSettings)
    .where(eq(inboundEmailSettings.userId, userId))
    .limit(2);
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const [settings] = rows;
  return {
    address: inboundSaveAddress(
      inboundEmailDomain(accountEnv(ctx).INBOUND_EMAIL_DOMAIN)
    ),
    enabled: settings?.enabled === true,
    lastReceivedAt: settings?.lastReceivedAt ?? null,
    sender: owner.email,
    senderVerified: owner.emailVerified === true,
  };
};

/** How the apps sign in, which needs no sign-in (`auth:getAuthMode`). */
export const authConfig = (ctx: Pick<ReadContext, "env">) => {
  const env = accountEnv(ctx);
  return {
    primary: "workos" as const,
    signupsDisabled: env.SIGNUPS_PAUSED?.trim().toLowerCase() === "true",
    accountChangesPaused: false,
    ...(env.WORKOS_CLIENT_ID ? { authKitClientId: env.WORKOS_CLIENT_ID } : {}),
    minimumAppVersions: {
      android: minimumVersion(
        env.MINIMUM_ANDROID_APP_VERSION,
        DEFAULT_MINIMUM_APP_VERSIONS.android
      ),
      apple: minimumVersion(
        env.MINIMUM_APPLE_APP_VERSION,
        DEFAULT_MINIMUM_APP_VERSIONS.apple
      ),
    },
  };
};

export const ACCOUNT_READS: AppReads = {
  // `apiKeys:listUserApiKeys`: the session owner's keys that aren't revoked.
  "apiKeys:listUserApiKeys": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? listApiKeys(ctx.global, ctx.teakUserId) : []
  ),
  "auth:getAuthMode": appRead(z.strictObject({}), (ctx) => authConfig(ctx)),

  "auth:getAuthUser": appRead(z.strictObject({}), (ctx) => sessionProfile(ctx)),

  "auth:getCurrentUser": appRead(z.strictObject({}), async (ctx) => {
    const profile = await sessionProfile(ctx);
    if (!profile) {
      return null;
    }
    const { canCreateCard, cardCount, hasPremium } = await readCardAllowance(
      ctx,
      profile._id
    );
    return { ...profile, hasPremium, cardCount, canCreateCard };
  }),

  "auth:getCardCreationStatus": appRead(z.strictObject({}), async (ctx) => {
    const profile = await sessionProfile(ctx);
    if (!profile) {
      return null;
    }
    if (await readCardEntitlement(ctx, profile._id)) {
      return { hasPremium: true, canCreateCard: true };
    }
    return {
      hasPremium: false,
      canCreateCard: readFreeCardAllowance(ctx).canCreateCard,
    };
  }),

  "billing:getBillingStatus": appRead(z.strictObject({}), (ctx) => ({
    enabled: !billingDisabled(ctx),
  })),

  "billing:getSubscriptionStatus": appRead(z.strictObject({}), async (ctx) =>
    ctx.teakUserId && !billingDisabled(ctx)
      ? subscriptionStatusOf(await readCurrentSubscription(ctx, ctx.teakUserId))
      : null
  ),

  "settings/preferences:getPreferences": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? { locale: readAccountLocale(ctx) } : null
  ),

  "inbound/settings:getMine": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? inboundSettings(ctx, ctx.teakUserId) : null
  ),

  "workosConsents:listConnections": appRead(
    z.strictObject({
      paginationOpts,
      retryKey: z.string().optional(),
    }),
    (ctx, args) => listConnections(ctx, args.paginationOpts)
  ),

  "card/vaultSetup:getVaultSetup": appRead(z.strictObject({}), (ctx) => {
    if (!ctx.teakUserId) {
      return null;
    }
    const row = ctx.vault
      .select({ startedAt: vaultSetups.startedAt })
      .from(vaultSetups)
      .orderBy(asc(vaultSetups.creationTime), asc(vaultSetups.id))
      .limit(1)
      .get();
    return row ? { startedAt: row.startedAt, status: "running" } : null;
  }),
};
