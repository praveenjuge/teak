import type { Env } from "./env";
import { VAULT_MIGRATIONS, vaultFor } from "./vault/userVault";

// A name no Teak user ID can take (Convex IDs are lowercase alphanumerics), so
// the probe never wakes a real user's vault.
const PROBE_VAULT = "__healthz__";

// Wrangler's own bookkeeping table for `wrangler d1 migrations apply`.
const D1_MIGRATIONS = "d1_migrations";

export type Check =
  | { ok: true; migrations?: number }
  | { ok: false; error: string }
  | { ok: null; reason: "not bound" };

export interface Health {
  checks: { core: Check; global: Check; vault: Check };
  ok: boolean;
}

const failed = (error: unknown): Check => ({
  ok: false,
  error: error instanceof Error ? error.message : String(error),
});

const checkGlobal = async (env: Env): Promise<Check> => {
  try {
    const row = await env.GLOBAL_DB.prepare(
      `SELECT count(*) AS applied FROM ${D1_MIGRATIONS}`
    ).first<{ applied: number }>();
    const applied = row?.applied ?? 0;
    return applied > 0
      ? { ok: true, migrations: applied }
      : { ok: false, error: "no migrations applied" };
  } catch (error) {
    return failed(error);
  }
};

const checkVault = async (env: Env): Promise<Check> => {
  try {
    const applied = await vaultFor(env, PROBE_VAULT).appliedMigrations();
    return applied === VAULT_MIGRATIONS
      ? { ok: true, migrations: applied }
      : {
          ok: false,
          error: `applied ${applied} of ${VAULT_MIGRATIONS} migrations`,
        };
  } catch (error) {
    return failed(error);
  }
};

// The Core Worker's own liveness route, over the service binding. The host
// is only a label: a service binding ignores it.
const checkCore = async (env: Env): Promise<Check> => {
  if (!env.CORE) {
    return { ok: null, reason: "not bound" };
  }
  try {
    const response = await env.CORE.fetch("https://core-worker/__health");
    return response.ok
      ? { ok: true }
      : { ok: false, error: `answered ${response.status}` };
  } catch (error) {
    return failed(error);
  }
};

/**
 * teak-api's own health: D1 answers with its migrations applied, a vault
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
