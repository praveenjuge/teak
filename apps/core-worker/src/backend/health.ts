import { Duration, Effect, Layer } from "effect";
import { GlobalDatabase, Vaults } from "../services";
import { log } from "../services/logging";
import type { Env } from "./env";
import { VAULT_MIGRATIONS } from "./vault/userVault";

// A name no Teak user ID can take (IDs are lowercase alphanumerics), so
// the probe never wakes a real user's vault.
const PROBE_VAULT = "__healthz__";

// Wrangler's own bookkeeping table for `wrangler d1 migrations apply`.
const D1_MIGRATIONS = "d1_migrations";

/**
 * The D1 migrations this Worker ships (migrations/global), in order;
 * `bun run deploy` applies them first. A test holds it to the folder.
 */
export const GLOBAL_MIGRATION_NAMES = [
  "0000_api_idempotency_keys",
  "0001_convex_global_tables",
  "0002_shadow_reads",
  "0003_users_moved_to_cloudflare",
  "0004_sweep_runs",
  "0005_account_router",
  "0006_drop_shadow_tables",
  "0007_drop_account_router",
] as const;

export const GLOBAL_MIGRATIONS = GLOBAL_MIGRATION_NAMES.length;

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
  log.error(`[healthz] ${check} unreachable`, error);
  return { ok: false, error: "unreachable" };
};

// At least every bundled migration: a Worker rolled back to an older version
// still runs against a database a newer one migrated.
const migrated = (applied: number, bundled: number): Check =>
  applied >= bundled
    ? { ok: true, migrations: applied }
    : { ok: false, error: `applied ${applied} of ${bundled} migrations` };

const checkGlobal: Effect.Effect<Check, never, GlobalDatabase> =
  GlobalDatabase.use(
    ({ sql }) =>
      sql<{
        applied: number;
      }>`SELECT count(*) AS applied FROM ${sql(D1_MIGRATIONS)}`
  ).pipe(
    Effect.map(([row]) => migrated(row?.applied ?? 0, GLOBAL_MIGRATIONS)),
    Effect.catch((error) => Effect.succeed(unreachable("global", error)))
  );

const checkVault: Effect.Effect<Check, never, Vaults> = Vaults.use((vaults) =>
  vaults.call(PROBE_VAULT, (vault) => vault.appliedMigrations())
).pipe(
  Effect.map((applied) => migrated(applied, VAULT_MIGRATIONS)),
  Effect.catch((error) => Effect.succeed(unreachable("vault", error.cause)))
);

// The file ops answer over the `CORE` self-binding.
const checkCore = (core: Env["CORE"]): Effect.Effect<Check> => {
  if (!core) {
    return Effect.succeed({ ok: null, reason: "not bound" });
  }
  return Effect.tryPromise({
    try: () => core.capabilities({}),
    catch: (error) => error,
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(CORE_TIMEOUT_MS),
      orElse: () => Effect.fail(new Error("timed out")),
    }),
    Effect.as<Check>({ ok: true }),
    Effect.catch((error) => Effect.succeed(unreachable("core", error)))
  );
};

/** `checkHealth`, on the binding services. */
export const health = (
  core: Env["CORE"]
): Effect.Effect<Health, never, GlobalDatabase | Vaults> =>
  Effect.all([checkGlobal, checkVault, checkCore(core)], {
    concurrency: "unbounded",
  }).pipe(
    Effect.map(([global, vault, coreCheck]) => ({
      ok: [global, vault, coreCheck].every((check) => check.ok !== false),
      checks: { global, vault, core: coreCheck },
    }))
  );

/**
 * The backend's own health: D1 answers with its migrations applied, a vault
 * wakes with every migration applied, and the Core Worker answers over its
 * service binding where one is bound.
 */
export const checkHealth = (env: Env): Promise<Health> =>
  Effect.runPromise(
    health(env.CORE).pipe(
      Effect.provide(
        Layer.merge(
          GlobalDatabase.layer(env.GLOBAL_DB),
          Vaults.layer(env.USER_VAULT)
        )
      )
    )
  );
