import type { VaultDb } from "../reads/context";
import { vaultRow, vaultRun } from "./vaultSql";

// `vault_meta`: facts about the vault itself, one text value per key
// (`created_at`, `locale`, `setup_started_at`, …).

type Vault = Pick<VaultDb, "sql">;

/** The value stored under `key`, or undefined. */
export const readMeta = (vault: Vault, key: string): string | undefined => {
  const { sql } = vault;
  return vaultRow<{ value: string }>(
    sql`SELECT value FROM vault_meta WHERE key = ${key}`
  )?.value;
};

/** Stores `value` under `key`, replacing what was there. */
export const writeMeta = (vault: Vault, key: string, value: string) => {
  const { sql } = vault;
  vaultRun(
    sql`INSERT INTO vault_meta (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
  );
};

/** Stores `value` under `key` unless something is there already. */
export const addMeta = (vault: Vault, key: string, value: string) => {
  const { sql } = vault;
  vaultRun(
    sql`INSERT INTO vault_meta (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO NOTHING`
  );
};

/** Removes `key`: whether it was there. */
export const deleteMeta = (vault: Vault, key: string): boolean => {
  const { sql } = vault;
  return (
    vaultRun(
      sql<{
        key: string;
      }>`DELETE FROM vault_meta WHERE key = ${key} RETURNING key`
    ).length > 0
  );
};
