import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { readBounded } from "../boundedRead";

/**
 * Whether an account is being deleted. Every writer that must stand down
 * during a deletion asks here, so this module imports nothing else of
 * Teak's but the leaf `boundedRead`: card, tag and folder code depend on it
 * without depending on the deletion itself.
 */
type DatabaseReaderCtx = Pick<MutationCtx | QueryCtx, "db">;

export const getAccountDeletionState = (
  ctx: DatabaseReaderCtx,
  userId: string
) =>
  ctx.db
    .query("accountDeletionStates")
    .withIndex("by_userId", (query) => query.eq("userId", userId))
    .unique();

/**
 * Whether an account moved to teak-api on Cloudflare (`accountMove.ts`).
 * Its rows here are a frozen copy: teak-api owns the account, and the stored
 * objects and vectors both backends share.
 */
export const accountMovedToCloudflare = async (
  ctx: DatabaseReaderCtx,
  userId: string
): Promise<boolean> => {
  // Every background writer asks here, so a duplicate owner row must not
  // throw: any row carrying the marker counts. An account has one owner
  // row; past a few duplicates the rest are dropped on purpose.
  const { rows } = await readBounded(
    ctx.db
      .query("users")
      .withIndex("by_teakUserId", (q) => q.eq("teakUserId", userId)),
    5
  );
  return rows.some((owner) => owner.movedToCloudflareAt !== undefined);
};

/**
 * Whether background writers must leave an account's rows alone: while an
 * account deletion runs, its batches own every row the user has (Convex
 * conflicts on rows read or written, so a racing write makes the deletion
 * batches retry until the whole deletion fails), and once an account moved
 * to teak-api nothing here may change its rows, objects or vectors.
 */
export const accountDeletionOwnsRows = async (
  ctx: DatabaseReaderCtx,
  userId: string | undefined
): Promise<boolean> =>
  userId !== undefined &&
  (Boolean(await getAccountDeletionState(ctx, userId)) ||
    (await accountMovedToCloudflare(ctx, userId)));

export const createAccountDeletionGate = (ctx: DatabaseReaderCtx) => {
  const owned = new Map<string, Promise<boolean>>();
  return (userId: string): Promise<boolean> => {
    let result = owned.get(userId);
    if (!result) {
      result = accountDeletionOwnsRows(ctx, userId);
      owned.set(userId, result);
    }
    return result;
  };
};

export const assertAccountNotDeleting = async (
  ctx: DatabaseReaderCtx,
  userId: string
) => {
  if (await getAccountDeletionState(ctx, userId)) {
    throw new ConvexError({
      code: "ACCOUNT_DELETION_IN_PROGRESS",
      message: "Account deletion is already in progress",
    });
  }
};
