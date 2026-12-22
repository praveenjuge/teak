import { Effect } from "effect";
import type { VaultDb } from "../reads/context";
import { vaultRow, vaultRun } from "./vaultSql";

type Vault = Pick<VaultDb, "sql">;

export const readMeta = Effect.fnUntraced(function* (
  vault: Vault,
  key: string
): Effect.fn.Return<string | undefined> {
  const { sql } = vault;
  return (yield* vaultRow<{ value: string }>(
    sql`SELECT value FROM vault_meta WHERE key = ${key}`
  ))?.value;
});

export const writeMeta = Effect.fnUntraced(function* (
  vault: Vault,
  key: string,
  value: string
) {
  const { sql } = vault;
  yield* vaultRun(
    sql`INSERT INTO vault_meta (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
  );
});

export const addMeta = Effect.fnUntraced(function* (
  vault: Vault,
  key: string,
  value: string
) {
  const { sql } = vault;
  yield* vaultRun(
    sql`INSERT INTO vault_meta (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO NOTHING`
  );
});

export const deleteMeta = Effect.fnUntraced(function* (
  vault: Vault,
  key: string
): Effect.fn.Return<boolean> {
  const { sql } = vault;
  return (
    (yield* vaultRun(
      sql<{
        key: string;
      }>`DELETE FROM vault_meta WHERE key = ${key} RETURNING key`
    )).length > 0
  );
});
