import type { Doc } from "@teak/api/appApi/model";
import { Effect } from "effect";
import {
  asGlobalFailure,
  type GlobalDatabaseFailed,
} from "../../services/globalDatabase";
import { users } from "../global/schema";
import type { GlobalDb, ResolvedOwner, SessionCaller } from "./context";
import { documentsOfRows } from "./documents";

// Which Teak user a session acts as: `workos/identity.ts`'s owner
// resolution, read from D1 `users`. Every signed-in app read runs it.

type UserDoc = Doc<"users">;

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

export const resolveSessionOwner = Effect.fnUntraced(function* (
  db: GlobalDb,
  workosUserId: string,
  emailVerified: boolean
): Effect.fn.Return<ResolvedOwner, GlobalDatabaseFailed> {
  const { sql } = db;
  const rows = documentsOfRows<UserDoc>(
    users,
    yield* asGlobalFailure(
      sql`SELECT * FROM users WHERE workos_user_id = ${workosUserId} LIMIT 2`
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

export const sessionTeakUserId = (session: SessionCaller | null) =>
  session?.emailVerified === true && session.owner.status === "ok"
    ? session.owner.teakUserId
    : null;
