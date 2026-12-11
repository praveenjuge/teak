import {
  DEFAULT_MINIMUM_APP_VERSIONS,
  parseAppVersion,
} from "@teak/shared/appVersions";
import {
  inboundEmailDomain,
  inboundSaveAddress,
} from "@teak/shared/inboundEmail";
import type { Doc } from "@teak/shared/model";
import { OAUTH_SURFACES } from "@teak/shared/oauthSurfaces";
import { subscriptionStatusOf } from "@teak/shared/polarPlans";
import { CONNECT_CONSENT_ID, WORKOS_CLIENT_ID } from "@teak/shared/workosIds";
import { and, desc, eq, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { readSetting, settings } from "../../services/config";
import { onGlobal } from "../../services/globalDatabase";
import { listApiKeys } from "../global/apiKeys";
import { inboundEmailSettings, workosConsents } from "../global/schema";
import { type AppReads, appRead, paginationOpts } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { documentsFrom } from "../reads/documents";
import { decodePageCursor, lastPage, nextPage } from "../reads/pagination";
import { vaultSetupStartedAt } from "../vault/setup";
import {
  accountEnv,
  billingDisabled,
  cardAllowance,
  cardEntitlement,
  currentSubscription,
  ownerRow,
  profileOf,
  readAccountLocale,
  readFreeCardAllowance,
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

const listConnections = Effect.fn("account.listConnections")(function* (
  ctx: ReadContext,
  { numItems, cursor }: { cursor: string | null; numItems: number }
) {
  const { session, teakUserId } = ctx;
  if (!(session && teakUserId)) {
    return yield* Effect.fail(new Error("WorkOS sign-in required"));
  }
  if (!Number.isInteger(numItems) || numItems < 1 || numItems > 100) {
    return yield* Effect.fail(new Error("Invalid page size"));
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
    yield* onGlobal(ctx.global, (db) =>
      db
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
    )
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
});

/** `inbound/settings:getMine`, for a signed-in caller. */
const inboundSettings = Effect.fn("account.inboundSettings")(function* (
  ctx: ReadContext,
  userId: string
) {
  const owner = yield* ownerRow(ctx, userId);
  if (
    !owner ||
    owner.deletedAt !== undefined ||
    owner.workosDeletedAt !== undefined
  ) {
    return null;
  }
  const rows = yield* onGlobal(ctx.global, (db) =>
    db
      .select({
        enabled: inboundEmailSettings.enabled,
        lastReceivedAt: inboundEmailSettings.lastReceivedAt,
      })
      .from(inboundEmailSettings)
      .where(eq(inboundEmailSettings.userId, userId))
      .limit(2)
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  const [inbound] = rows;
  return {
    address: inboundSaveAddress(
      inboundEmailDomain(accountEnv(ctx).INBOUND_EMAIL_DOMAIN)
    ),
    enabled: inbound?.enabled === true,
    lastReceivedAt: inbound?.lastReceivedAt ?? null,
    sender: owner.email,
    senderVerified: owner.emailVerified === true,
  };
});

/** How the apps sign in, which needs no sign-in (`auth:getAuthMode`). */
export const authConfig = (ctx: Pick<ReadContext, "env">) => {
  const env = accountEnv(ctx);
  return {
    primary: "workos" as const,
    signupsDisabled: readSetting(env, settings.signupsPaused),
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
  "apiKeys:listUserApiKeys": appRead(Schema.Struct({}), (ctx) => {
    const { teakUserId } = ctx;
    return teakUserId
      ? onGlobal(ctx.global, (db) => listApiKeys(db, teakUserId))
      : Effect.succeed([]);
  }),
  "auth:getAuthMode": appRead(Schema.Struct({}), (ctx) => authConfig(ctx)),

  "auth:getAuthUser": appRead(Schema.Struct({}), (ctx) => profileOf(ctx)),

  "auth:getCurrentUser": appRead(
    Schema.Struct({}),
    Effect.fn("account.currentUser")(function* (ctx) {
      const profile = yield* profileOf(ctx);
      if (!profile) {
        return null;
      }
      const { canCreateCard, cardCount, hasPremium } = yield* cardAllowance(
        ctx,
        profile._id
      );
      return { ...profile, hasPremium, cardCount, canCreateCard };
    })
  ),

  "auth:getCardCreationStatus": appRead(
    Schema.Struct({}),
    Effect.fn("account.cardCreationStatus")(function* (ctx) {
      const profile = yield* profileOf(ctx);
      if (!profile) {
        return null;
      }
      if (yield* cardEntitlement(ctx, profile._id)) {
        return { hasPremium: true, canCreateCard: true };
      }
      return {
        hasPremium: false,
        canCreateCard: readFreeCardAllowance(ctx).canCreateCard,
      };
    })
  ),

  "billing:getBillingStatus": appRead(Schema.Struct({}), (ctx) => ({
    enabled: !billingDisabled(ctx),
  })),

  "billing:getSubscriptionStatus": appRead(Schema.Struct({}), (ctx) =>
    ctx.teakUserId && !billingDisabled(ctx)
      ? Effect.map(
          currentSubscription(ctx, ctx.teakUserId),
          subscriptionStatusOf
        )
      : Effect.succeed(null)
  ),

  "settings/preferences:getPreferences": appRead(Schema.Struct({}), (ctx) =>
    ctx.teakUserId ? { locale: readAccountLocale(ctx) } : null
  ),

  "inbound/settings:getMine": appRead(Schema.Struct({}), (ctx) =>
    ctx.teakUserId ? inboundSettings(ctx, ctx.teakUserId) : Effect.succeed(null)
  ),

  "workosConsents:listConnections": appRead(
    Schema.Struct({
      paginationOpts,
      retryKey: Schema.optional(Schema.String),
    }),
    (ctx, args) => listConnections(ctx, args.paginationOpts)
  ),

  "card/vaultSetup:getVaultSetup": appRead(Schema.Struct({}), (ctx) => {
    if (!ctx.teakUserId) {
      return null;
    }
    const startedAt = vaultSetupStartedAt(ctx.vault);
    return startedAt === null ? null : { startedAt, status: "running" };
  }),
};
