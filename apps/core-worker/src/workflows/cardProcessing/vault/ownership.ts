import { eq } from "drizzle-orm";
import type { BackgroundContext } from "../../../backend/background/context";
import { assertKeyInNamespace } from "../../../backend/background/core";
import { inVault, type VaultCall } from "../../../backend/background/vaultCall";
import {
  accountDeletionStates,
  accountStorageObjects,
  users,
} from "../../../backend/global/schema";
import { newDocumentId } from "../../../backend/writes/store";

// The stored objects an account owns (`storage/ownership.ts`): a run
// registers each key before it uploads, so an account being deleted refuses
// them and its deletion finds every one. Ownership lives in D1
// (`account_storage_objects`), so it is registered before the vault's
// transaction opens (`prepare`); the transaction answers.

/** `accountClosedOrClosing`. */
const accountClosedOrClosing = async (
  bg: BackgroundContext
): Promise<boolean> => {
  const { global } = bg.stores;
  const [deletion] = await global
    .select({ id: accountDeletionStates.id })
    .from(accountDeletionStates)
    .where(eq(accountDeletionStates.userId, bg.teakUserId))
    .limit(1);
  if (deletion) {
    return true;
  }
  const [owner] = await global
    .select({ deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.teakUserId, bg.teakUserId))
    .limit(1);
  return (owner?.deletedAt ?? null) !== null;
};

/**
 * `registerOwnedObject`: records that the vault's owner owns `key`, unless
 * the account is closed or closing (false). A key another account owns is
 * refused.
 */
export const registerOwnedObject = async (
  bg: BackgroundContext,
  {
    exportJobId,
    key,
    userId,
  }: { exportJobId?: string; key: string; userId: string }
): Promise<boolean> => {
  assertKeyInNamespace(bg.env, key);
  // A vault registers keys for its own owner only.
  if (userId !== bg.teakUserId) {
    throw new Error("storage_owner_conflict");
  }
  if (await accountClosedOrClosing(bg)) {
    return false;
  }
  const { global } = bg.stores;
  const matches = await global
    .select({ userId: accountStorageObjects.userId })
    .from(accountStorageObjects)
    .where(eq(accountStorageObjects.key, key))
    .limit(2);
  if (matches.some((row) => row.userId !== userId) || matches.length > 1) {
    throw new Error("storage_owner_conflict");
  }
  if (matches.length === 0) {
    await global.insert(accountStorageObjects).values({
      id: newDocumentId(),
      creationTime: bg.now(),
      userId,
      key,
      ...(exportJobId ? { exportJobId } : {}),
    });
  }
  return true;
};

/**
 * A run's registration of a key it is about to upload: false when the
 * account is closed or closing (it may have started closing since the key
 * was registered), so nothing may be uploaded.
 */
export const registerObjectInVault = (
  call: VaultCall,
  args: Parameters<typeof registerOwnedObject>[1]
): Promise<boolean> =>
  inVault(
    call,
    (ctx, registered: boolean) => registered && !ctx.account.closed,
    {
      prepare: (bg) => registerOwnedObject(bg, args),
    }
  );
