import { eq } from "drizzle-orm";
import { Schema } from "effect";
import { inboundEmailSettings, users } from "../global/schema";
import { refuse } from "../writes/context";
import { queueBackendEvent } from "../writes/outbox";
import { checkLimit, spendLimit } from "../writes/rateLimits";
import { newDocumentId } from "../writes/store";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  requireOwner,
} from "./context";

// Save by email's switch (`inbound/settings.ts`): D1
// `inbound_email_settings`, which the inbound mail path reads before it opens
// a sender's vault. A change spends the owner's `inboundEmailSettings` limit
// and queues `email_save_toggled`, both in the vault.

/** `signInEmail`'s verification: mail is accepted only from a verified address. */
const senderVerified = async (ctx: AccountContext, teakUserId: string) => {
  const rows = await ctx.global
    .select({
      emailVerified: users.emailVerified,
      deletedAt: users.deletedAt,
      workosDeletedAt: users.workosDeletedAt,
    })
    .from(users)
    .where(eq(users.teakUserId, teakUserId))
    .limit(2);
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const [user] = rows;
  return Boolean(
    user &&
      user.deletedAt === null &&
      user.workosDeletedAt === null &&
      user.emailVerified === true
  );
};

const setEnabled = async (ctx: AccountContext, enabled: boolean) => {
  const { teakUserId } = requireOwner(ctx);
  if (enabled && !(await senderVerified(ctx, teakUserId))) {
    throw refuse(
      "EMAIL_UNVERIFIED",
      "Verify your sign-in email to turn on Save by email."
    );
  }
  const limited = () =>
    refuse("RATE_LIMITED", "Too many changes. Try again in a minute.");
  if (
    !(
      await ctx.vault((w) =>
        checkLimit(w, "inboundEmailSettings", { key: teakUserId })
      )
    ).ok
  ) {
    throw limited();
  }
  const rows = await ctx.global
    .select()
    .from(inboundEmailSettings)
    .where(eq(inboundEmailSettings.userId, teakUserId))
    .limit(2);
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const [existing] = rows;
  if (existing ? existing.enabled === enabled : !enabled) {
    // The token is spent even when nothing changes.
    await ctx.vault((w) =>
      spendLimit(w, "inboundEmailSettings", { key: teakUserId })
    );
    return null;
  }
  // The token and the event commit together; the switch follows.
  const spent = await ctx.vault((w) => {
    const limit = spendLimit(w, "inboundEmailSettings", { key: teakUserId });
    if (limit.ok) {
      queueBackendEvent(w, "email_save_toggled", teakUserId, { enabled });
    }
    return limit.ok;
  });
  if (!spent) {
    throw limited();
  }
  if (existing) {
    await ctx.global
      .update(inboundEmailSettings)
      .set({ enabled, updatedAt: ctx.now })
      .where(eq(inboundEmailSettings.id, existing.id));
  } else {
    await ctx.global.insert(inboundEmailSettings).values({
      id: newDocumentId(),
      creationTime: ctx.now,
      userId: teakUserId,
      enabled,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
  }
  return null;
};

export const INBOUND_WRITES: AccountWrites = {
  "inbound/settings:enable": accountWrite(Schema.Struct({}), (ctx) =>
    setEnabled(ctx, true)
  ),
  "inbound/settings:disable": accountWrite(Schema.Struct({}), (ctx) =>
    setEnabled(ctx, false)
  ),
};
