import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_ADMIN_TOKEN } from "../lib/teak-api-local.ts";
import { runCommand } from "./proc.ts";
import type { WorktreePorts } from "./worktree-env.ts";

// teak-api (apps/api-worker) under `wrangler dev` in local mode, one per
// checkout: D1 and the UserVault Durable Objects live in Miniflare under
// .agents/.state, so nothing reaches Cloudflare or another checkout. The
// config is written from the deployed one (apps/api-worker/wrangler.jsonc),
// so a binding added there runs locally without another edit.

const ROOT = join(import.meta.dir, "../..");
const WORKER_DIR = join(ROOT, "apps/api-worker");
const STATE_ROOT = join(ROOT, ".agents/.state/teak-api");

/**
 * This checkout's own Wrangler dev registry, which `wrangler dev` sessions use
 * to find each other's service bindings. The default registry is shared by
 * every checkout on the machine, where a Worker name like the local Core
 * Worker's would match another checkout's.
 */
export const WRANGLER_REGISTRY = join(ROOT, ".agents/.state/wrangler-registry");

export const teakApiOrigin = (ports: Pick<WorktreePorts, "teakApi">) =>
  `http://127.0.0.1:${ports.teakApi}`;

export interface DeployedWorker {
  d1_databases: {
    binding: string;
    database_id?: string;
    database_name: string;
    migrations_dir: string;
  }[];
  services: { binding: string; entrypoint?: string; service: string }[];
  vars?: Record<string, string>;
  [key: string]: unknown;
}

// Keys that only make sense for the deployed Worker: its account, where it is
// served, and its log settings.
const DEPLOYED_ONLY = new Set([
  "$schema",
  "account_id",
  "observability",
  "preview_urls",
  "routes",
  "workers_dev",
]);

/**
 * Deployed vars that name production WorkOS: a local Worker never trusts
 * production's Connect tokens.
 */
const PRODUCTION_VARS = new Set(["WORKOS_AUTHKIT_DOMAIN"]);

export const readDeployedWorker = (): DeployedWorker =>
  Bun.JSONC.parse(
    readFileSync(join(WORKER_DIR, "wrangler.jsonc"), "utf8")
  ) as DeployedWorker;

export { LOCAL_ADMIN_TOKEN } from "../lib/teak-api-local.ts";

/** The Convex deployment a local teak-api's account copy reads. */
/** The deployed Core Worker's name, which teak-api's service bindings name. */
const CORE_WORKER_SERVICE = "core-worker";

export interface CopySource {
  convexSiteUrl: string;
  /**
   * That deployment's WORKFLOW_RPC_SECRET. The E2E stack derives its own;
   * beside the shared deployment it is left out, and a developer who wants
   * to copy from it puts it in `.dev.vars` beside the local config.
   */
  rpcSecret?: string;
}

export interface TeakApiOptions {
  /** Where the account copy reads from; unset, `/internal` answers 404. */
  copySource?: CopySource;
  /**
   * The local Worker the `CORE` service binding names. Unset leaves it
   * unbound, where no Core Worker runs beside teak-api.
   */
  coreWorker?: string;
  /**
   * The local files Worker's origin and signing secret, which Convex's
   * functions read to sign file links, as the local Convex backend does.
   */
  files?: { base: string; signingSecret: string };
  /** Wipe the local D1 and vaults first (the E2E stack starts empty). */
  fresh: boolean;
  /** `dev` beside the shared deployment, `e2e` on the local stack. */
  kind: "dev" | "e2e";
  /**
   * Writes on for every account (the default). Off, they follow the routing
   * table as the deployed Worker's do (the routed stack).
   */
  servesWrites?: boolean;
  /** Aborted when the stack stops: no Worker starts after it. */
  signal?: AbortSignal;
  /** The AuthKit client, and the emulator's API and key on the E2E stack. */
  workos: { apiBaseUrl?: string; apiKey?: string; clientId: string };
}

/**
 * The local Worker's config: the deployed one without its deployed-only keys,
 * so every binding and var it gains runs locally too, with local values for
 * its name, entry, D1, Core Worker and WorkOS client.
 */
export const teakApiConfig = (
  options: TeakApiOptions,
  deployed: DeployedWorker = readDeployedWorker()
) => {
  const shared = Object.fromEntries(
    Object.entries(deployed).filter(([key]) => !DEPLOYED_ONLY.has(key))
  );
  return {
    ...shared,
    name: `teak-api-${options.kind}`,
    main: join(WORKER_DIR, "src/index.ts"),
    d1_databases: deployed.d1_databases.map((database) => ({
      ...database,
      // Local D1 keys its file by this ID; it never names a real database.
      database_id: `${database.database_name}-local`,
      migrations_dir: join(WORKER_DIR, database.migrations_dir),
    })),
    // Every binding to the deployed Core Worker (its ops, its background
    // entrypoint) names the local one, or is left out without one.
    services: options.coreWorker
      ? deployed.services.map((service) =>
          service.service === CORE_WORKER_SERVICE
            ? { ...service, service: options.coreWorker }
            : service
        )
      : deployed.services.filter(
          (service) => service.service !== CORE_WORKER_SERVICE
        ),
    vars: {
      ...Object.fromEntries(
        Object.entries(deployed.vars ?? {}).filter(
          ([key]) => !PRODUCTION_VARS.has(key)
        )
      ),
      // Local vaults take writes; the deployed Worker never sets this.
      ...(options.servesWrites === false
        ? {}
        : { TEAK_API_SERVES_WRITES: "true" }),
      WORKOS_CLIENT_ID: options.workos.clientId,
      ...(options.workos.apiBaseUrl
        ? { WORKOS_API_BASE_URL: options.workos.apiBaseUrl }
        : {}),
      // The emulator's key: never a real WorkOS key in a local config.
      ...(options.workos.apiKey
        ? { WORKOS_API_KEY: options.workos.apiKey }
        : {}),
      ...(options.files
        ? {
            FILES_BASE: options.files.base,
            FILES_SIGNING_SECRET: options.files.signingSecret,
          }
        : {}),
      ...(options.copySource
        ? {
            CONVEX_SITE_URL: options.copySource.convexSiteUrl,
            // nosemgrep: codacy.yaml.security.hard-coded-tokens
            TEAK_API_ADMIN_TOKEN: LOCAL_ADMIN_TOKEN,
            ...(options.copySource.rpcSecret
              ? { WORKFLOW_RPC_SECRET: options.copySource.rpcSecret }
              : {}),
          }
        : {}),
    } as Record<string, string>,
  };
};

export interface RunningTeakApi {
  child: ChildProcess;
  origin: string;
}

/**
 * The environment for a local `wrangler` run on this checkout's stack: no
 * account, no telemetry, and this checkout's own dev registry.
 */
export const localWranglerEnv = (
  env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv => ({
  ...env,
  // Local mode needs no account; never pick up a developer's login.
  CLOUDFLARE_API_TOKEN: "",
  WRANGLER_REGISTRY_PATH: WRANGLER_REGISTRY,
  WRANGLER_SEND_METRICS: "false",
});

/** What starting teak-api runs and where it keeps state; tests pass fakes. */
export interface TeakApiRuntime {
  runCommand: typeof runCommand;
  spawn: typeof spawn;
  stateRoot: string;
}

const RUNTIME: TeakApiRuntime = { runCommand, spawn, stateRoot: STATE_ROOT };

/**
 * Applies teak-api's D1 migrations to its local database, then starts it.
 * Resolves once `wrangler dev` is spawned; wait for `/v1/healthz` to know it
 * answers.
 */
export const startTeakApi = async (
  ports: Pick<WorktreePorts, "teakApi" | "teakApiInspector">,
  log: NodeJS.WritableStream,
  options: TeakApiOptions,
  env: NodeJS.ProcessEnv = process.env,
  runtime: TeakApiRuntime = RUNTIME
): Promise<RunningTeakApi> => {
  const stateDir = join(runtime.stateRoot, options.kind);
  if (options.fresh) {
    rmSync(stateDir, { force: true, recursive: true });
  }
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(WRANGLER_REGISTRY, { recursive: true });
  const config = join(stateDir, "wrangler.json");
  const persist = join(stateDir, "state");
  writeFileSync(config, `${JSON.stringify(teakApiConfig(options), null, 2)}\n`);

  const migrated = await runtime.runCommand(
    [
      "bunx",
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "GLOBAL_DB",
      "--local",
      "--config",
      config,
      "--persist-to",
      persist,
    ],
    { cwd: WORKER_DIR, env: localWranglerEnv(env), timeoutMs: 120_000 }
  );
  log.write(migrated.stdout);
  log.write(migrated.stderr);
  if (migrated.exitCode !== 0) {
    throw new Error("teak-api's local D1 migrations failed; see the stack log");
  }
  // The stack stopped while the migrations ran; nothing would stop a Worker
  // spawned now.
  if (options.signal?.aborted) {
    throw new Error("the stack stopped before teak-api started");
  }

  const child = runtime.spawn(
    "bunx",
    [
      "wrangler",
      "dev",
      "--config",
      config,
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(ports.teakApi),
      "--inspector-port",
      String(ports.teakApiInspector),
      "--persist-to",
      persist,
      "--show-interactive-dev-session=false",
      // `/__scheduled` runs a Cron Trigger tick on demand (the sweeps).
      "--test-scheduled",
    ],
    {
      cwd: WORKER_DIR,
      detached: true,
      env: localWranglerEnv(env),
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream?.pipe(log, { end: false });
  }
  return { child, origin: teakApiOrigin(ports) };
};
