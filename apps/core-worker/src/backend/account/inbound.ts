import { Effect, Schema } from "effect";
import { asGlobalFailure } from "../../services/globalDatabase";
import { refuse } from "../writes/context";
import { queueBackendEvent } from "../writes/outbox";
import { checkLimit, spendLimit } from "../writes/rateLimits";
import { newDocumentId } from "../writes/store";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  owner,
} from "./context";

// Save by email's switch (`inbound/settings.ts`): D1
// `inbound_email_settings`, which the inbound mail path reads before it opens
// a sender's vault. A change spends the owner's `inboundEmailSettings` limit
// and queues `email_save_toggled`, both in the vault.

/** `signInEmail`'s verification: mail is accepted only from a verified address. */
const senderVerified = Effect.fn("inbound.senderVerified")(function* (
  ctx: AccountContext,
  teakUserId: string
) {
  const { sql } = ctx.global;
  const rows = yield* asGlobalFailure(
    sql<{
      deletedAt: number | null;
      emailVerified: number;
      workosDeletedAt: number | null;
    }>`SELECT email_verified AS "emailVerified", deleted_at AS "deletedAt", workos_deleted_at AS "workosDeletedAt" FROM users WHERE teak_user_id = ${teakUserId} LIMIT 2`
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  const [user] = rows;
  return Boolean(
    user &&
      user.deletedAt === null &&
      user.workosDeletedAt === null &&
      user.emailVerified === 1
  );
});

const setEnabled = Effect.fn("inbound.setEnabled")(function* (
  ctx: AccountContext,
  enabled: boolean
) {
  const { teakUserId } = yield* owner(ctx);
  if (enabled && !(yield* senderVerified(ctx, teakUserId))) {
    return yield* Effect.fail(
      refuse(
        "EMAIL_UNVERIFIED",
        "Verify your sign-in email to turn on Save by email."
      )
    );
  }
  const limited = () =>
    Effect.fail(
      refuse("RATE_LIMITED", "Too many changes. Try again in a minute.")
    );
  if (
    !(yield* ctx.writing((w) =>
      checkLimit(w, "inboundEmailSettings", { key: teakUserId })
    )).ok
  ) {
    return yield* limited();
  }
  const { sql } = ctx.global;
  const rows = yield* asGlobalFailure(
    sql<{
      enabled: number;
      id: string;
    }>`SELECT id, enabled FROM inbound_email_settings WHERE user_id = ${teakUserId} LIMIT 2`
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  const [existing] = rows;
  if (existing ? (existing.enabled === 1) === enabled : !enabled) {
    // The token is spent even when nothing changes.
    yield* ctx.writing((w) =>
      spendLimit(w, "inboundEmailSettings", { key: teakUserId })
    );
    return null;
  }
  // The token and the event commit together; the switch follows.
  const spent = yield* ctx.writing((w) => {
    const limit = spendLimit(w, "inboundEmailSettings", { key: teakUserId });
    if (limit.ok) {
      queueBackendEvent(w, "email_save_toggled", teakUserId, { enabled });
    }
    return limit.ok;
  });
  if (!spent) {
    return yield* limited();
  }
  yield* asGlobalFailure(
    existing
      ? sql`UPDATE inbound_email_settings SET enabled = ${enabled ? 1 : 0}, updated_at = ${ctx.now} WHERE id = ${existing.id}`
      : sql`INSERT INTO inbound_email_settings ${sql.insert({
          id: newDocumentId(),
          creation_time: ctx.now,
          user_id: teakUserId,
          enabled: enabled ? 1 : 0,
          created_at: ctx.now,
          updated_at: ctx.now,
        })}`
  );
  return null;
});

export const INBOUND_WRITES: AccountWrites = {
  "inbound/settings:enable": accountWrite(Schema.Struct({}), (ctx) =>
    setEnabled(ctx, true)
  ),
  "inbound/settings:disable": accountWrite(Schema.Struct({}), (ctx) =>
    setEnabled(ctx, false)
  ),
};
