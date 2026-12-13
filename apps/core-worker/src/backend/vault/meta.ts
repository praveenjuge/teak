import type { VaultDb } from "../reads/context";
import { vaultRow, vaultRun } from "./vaultSql";

type Vault = Pick<VaultDb, "sql">;

export const readMeta = (vault: Vault, key: string): string | undefined => {
  const { sql } = vault;
  return vaultRow<{ value: string }>(
    sql`SELECT value FROM vault_meta WHERE key = ${key}`
  )?.value;
};

export const writeMeta = (vault: Vault, key: string, value: string) => {
  const { sql } = vault;
  vaultRun(
    sql`INSERT INTO vault_meta (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
  );
};

export const addMeta = (vault: Vault, key: string, value: string) => {
  const { sql } = vault;
  vaultRun(
    sql`INSERT INTO vault_meta (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO NOTHING`
  );
};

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
