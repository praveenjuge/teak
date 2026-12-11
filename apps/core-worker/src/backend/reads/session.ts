import type { Doc } from "@teak/shared/model";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import {
  type GlobalDatabaseFailed,
  onGlobal,
} from "../../services/globalDatabase";
import { users } from "../global/schema";
import type { GlobalDb, ResolvedOwner, SessionCaller } from "./context";
import { documentsFrom } from "./documents";

// Which Teak user a session acts as: `workos/identity.ts`'s owner
// resolution, read from D1 `users`. Every signed-in app read runs it.

type UserDoc = Doc<"users">;

/** `checkOwnerRow` for a session token, which carries its own verification. */
export const checkSessionOwner = (
  row: UserDoc,
  emailVerified: boolean
): ResolvedOwner => {
  if (row.deletedAt !== undefined || row.workosDeletedAt !== undefined) {
    return {
      status: "denied",
      reason:
        row.deletedAt === undefined ? "workos_deleted_user" : "deleted_user",
    };
  }
  if (row.deletionStartedAt !== undefined) {
    return { status: "denied", reason: "deleting_user" };
  }
  if (row.emailVerified === false || !emailVerified) {
    return { status: "denied", reason: "verify_email" };
  }
  return { status: "ok", teakUserId: row.teakUserId };
};

/** The session's owner: one `users` row for its WorkOS user, checked. */
export const resolveSessionOwner = Effect.fnUntraced(function* (
  db: GlobalDb,
  workosUserId: string,
  emailVerified: boolean
): Effect.fn.Return<ResolvedOwner, GlobalDatabaseFailed> {
  const rows = documentsFrom<UserDoc>(
    users,
    yield* onGlobal(db, (global) =>
      global
        .select()
        .from(users)
        .where(eq(users.workosUserId, workosUserId))
        .limit(2)
        .values()
    )
  );
  const [row] = rows;
  if (rows.length !== 1 || !row) {
    return {
      status: "denied",
      reason: rows.length ? "duplicate_mapping" : "missing_mapping",
    };
  }
  return checkSessionOwner(row, emailVerified);
});

/**
 * The Teak user a session's reads are for: the owner, when the token's
 * address is verified and the owner resolves.
 */
export const sessionTeakUserId = (session: SessionCaller | null) =>
  session?.emailVerified === true && session.owner.status === "ok"
    ? session.owner.teakUserId
    : null;
