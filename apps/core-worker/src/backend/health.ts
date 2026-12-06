import globalJournal from "../../migrations/global/meta/_journal.json";
import type { Env } from "./env";
import { VAULT_MIGRATIONS, vaultFor } from "./vault/userVault";

// A name no Teak user ID can take (IDs are lowercase alphanumerics), so
// the probe never wakes a real user's vault.
const PROBE_VAULT = "__healthz__";

// Wrangler's own bookkeeping table for `wrangler d1 migrations apply`.
const D1_MIGRATIONS = "d1_migrations";

/** The D1 migrations this Worker ships; `bun run deploy` applies them first. */
export const GLOBAL_MIGRATIONS = globalJournal.entries.length;

const CORE_TIMEOUT_MS = 5000;

export type Check =
  | { ok: true; migrations?: number }
  | { ok: false; error: string }
  | { ok: null; reason: "not bound" };

export interface Health {
  checks: { core: Check; global: Check; vault: Check };
  ok: boolean;
}

// The route is public, so a failure answers a fixed label and only the log
// keeps what went wrong.
const unreachable = (check: string, error: unknown): Check => {
  console.error(`[healthz] ${check} unreachable`, error);
  return { ok: false, error: "unreachable" };
};

// At least every bundled migration: a Worker rolled back to an older version
// still runs against a database a newer one migrated.
const migrated = (applied: number, bundled: number): Check =>
  applied >= bundled
    ? { ok: true, migrations: applied }
    : { ok: false, error: `applied ${applied} of ${bundled} migrations` };

const checkGlobal = async (env: Env): Promise<Check> => {
  try {
    const row = await env.GLOBAL_DB.prepare(
      `SELECT count(*) AS applied FROM ${D1_MIGRATIONS}`
    ).first<{ applied: number }>();
    return migrated(row?.applied ?? 0, GLOBAL_MIGRATIONS);
  } catch (error) {
    return unreachable("global", error);
  }
};

const checkVault = async (env: Env): Promise<Check> => {
  try {
    const applied = await vaultFor(env, PROBE_VAULT).appliedMigrations();
    return migrated(applied, VAULT_MIGRATIONS);
  } catch (error) {
    return unreachable("vault", error);
  }
};

// The file ops answer over the `CORE` self-binding.
const checkCore = async (env: Env): Promise<Check> => {
  if (!env.CORE) {
    return { ok: null, reason: "not bound" };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      env.CORE.run("capabilities", {}),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("timed out")),
          CORE_TIMEOUT_MS
        );
      }),
    ]);
    return { ok: true };
  } catch (error) {
    return unreachable("core", error);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The backend's own health: D1 answers with its migrations applied, a vault
 * wakes with every migration applied, and the Core Worker answers over its
 * service binding where one is bound.
 */
export const checkHealth = async (env: Env): Promise<Health> => {
  const [global, vault, core] = await Promise.all([
    checkGlobal(env),
    checkVault(env),
    checkCore(env),
  ]);
  return {
    ok: [global, vault, core].every((check) => check.ok !== false),
    checks: { global, vault, core },
  };
};
