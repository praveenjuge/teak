import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

interface DeployedWorker {
  compatibility_date: string;
  compatibility_flags: string[];
  d1_databases: {
    binding: string;
    database_name: string;
    migrations_dir: string;
  }[];
  durable_objects: { bindings: { class_name: string; name: string }[] };
  exports: Record<string, unknown>;
  name: string;
  rules: unknown[];
  services: { binding: string; service: string }[];
}

const readDeployedWorker = (): DeployedWorker =>
  Bun.JSONC.parse(
    readFileSync(join(WORKER_DIR, "wrangler.jsonc"), "utf8")
  ) as DeployedWorker;

export interface TeakApiOptions {
  /**
   * The local Worker the `CORE` service binding names. Unset leaves it
   * unbound, where no Core Worker runs beside teak-api.
   */
  coreWorker?: string;
  /** Wipe the local D1 and vaults first (the E2E stack starts empty). */
  fresh: boolean;
  /** `dev` beside the shared deployment, `e2e` on the local stack. */
  kind: "dev" | "e2e";
  workos: { apiBaseUrl?: string; clientId: string };
}

/** The local Worker's config: the deployed one, with local-only values. */
export const teakApiConfig = (options: TeakApiOptions) => {
  const deployed = readDeployedWorker();
  return {
    name: `teak-api-${options.kind}`,
    main: join(WORKER_DIR, "src/index.ts"),
    compatibility_date: deployed.compatibility_date,
    compatibility_flags: deployed.compatibility_flags,
    rules: deployed.rules,
    d1_databases: deployed.d1_databases.map((database) => ({
      ...database,
      // Local D1 keys its file by this ID; it never names a real database.
      database_id: `${database.database_name}-local`,
      migrations_dir: join(WORKER_DIR, database.migrations_dir),
    })),
    durable_objects: deployed.durable_objects,
    exports: deployed.exports,
    services: options.coreWorker
      ? deployed.services.map((service) =>
          service.binding === "CORE"
            ? { ...service, service: options.coreWorker }
            : service
        )
      : deployed.services.filter((service) => service.binding !== "CORE"),
    vars: {
      WORKOS_CLIENT_ID: options.workos.clientId,
      ...(options.workos.apiBaseUrl
        ? { WORKOS_API_BASE_URL: options.workos.apiBaseUrl }
        : {}),
    },
  };
};

export interface RunningTeakApi {
  child: ChildProcess;
  origin: string;
}

const wranglerEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  // Local mode needs no account; never pick up a developer's login.
  CLOUDFLARE_API_TOKEN: "",
  WRANGLER_REGISTRY_PATH: WRANGLER_REGISTRY,
  WRANGLER_SEND_METRICS: "false",
});

/**
 * Applies teak-api's D1 migrations to its local database, then starts it.
 * Resolves once `wrangler dev` is spawned; wait for `/v1/healthz` to know it
 * answers.
 */
export const startTeakApi = async (
  ports: Pick<WorktreePorts, "teakApi" | "teakApiInspector">,
  log: NodeJS.WritableStream,
  options: TeakApiOptions,
  env: NodeJS.ProcessEnv = process.env
): Promise<RunningTeakApi> => {
  const stateDir = join(STATE_ROOT, options.kind);
  if (options.fresh) {
    rmSync(stateDir, { force: true, recursive: true });
  }
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(WRANGLER_REGISTRY, { recursive: true });
  const config = join(stateDir, "wrangler.json");
  const persist = join(stateDir, "state");
  writeFileSync(config, `${JSON.stringify(teakApiConfig(options), null, 2)}\n`);

  const migrated = await runCommand(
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
    { cwd: WORKER_DIR, env: wranglerEnv(env), timeoutMs: 120_000 }
  );
  log.write(migrated.stdout);
  log.write(migrated.stderr);
  if (migrated.exitCode !== 0) {
    throw new Error("teak-api's local D1 migrations failed; see the stack log");
  }

  const child = spawn(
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
    ],
    {
      cwd: WORKER_DIR,
      detached: true,
      env: wranglerEnv(env),
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream?.pipe(log, { end: false });
  }
  return { child, origin: teakApiOrigin(ports) };
};
