import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_ADMIN_TOKEN } from "../../lib/local-backend.ts";
import { runCommand } from "../proc.ts";
import { coreWorkerOrigin, type StackPorts, stackUrls } from "./config.ts";

// The Core Worker on the local stack, one per checkout: `wrangler dev`, with
// D1, the vaults, Workflows, Queues, R2, KV and Analytics Engine emulated by
// Miniflare under .agents/.state, so nothing reaches Cloudflare or another
// checkout. It serves the API at `/api` on `localhost`, as teakvault.com does.
//
// The E2E stack needs no Cloudflare account or Docker. Workers AI and the
// Vectorize index are service bindings to fakes (apps/core-worker/e2e/fakeAi.ts);
// Browser Run and the two Containers are absent, so screenshots and media
// rendering fail the way they do when those services are down. The link
// fetcher is a fake that answers like the missing Container, except for a
// hop to a `/teak-e2e-forward/<port>` path, which it makes to a server on
// that local port (apps/core-worker/e2e/fakeLinkFetcher.ts), so a link check
// can reach it.
//
// `bun run dev` uses the real services where it can, so a saved link is
// fetched, summarized and searchable: the Containers run in Docker when it
// is running, and Workers AI, Browser Run and the development Vectorize
// index are remote bindings while Wrangler is signed in. Without either, it
// falls back to the E2E stack's fakes.

const ROOT = join(import.meta.dir, "../../..");
const WORKER_DIR = join(ROOT, "apps/core-worker");
const STATE_ROOT = join(ROOT, ".agents/.state/core-worker");

/**
 * This checkout's own Wrangler dev registry, which `wrangler dev` sessions
 * use to find each other's bindings. The default registry is shared by every
 * checkout on the machine, where a Worker name like the local Core Worker's
 * would match another checkout's.
 */
export const WRANGLER_REGISTRY = join(ROOT, ".agents/.state/wrangler-registry");

/**
 * The local Worker's name. One stack runs per checkout, and each checkout
 * has its own dev registry (`WRANGLER_REGISTRY`), so the name is fixed.
 */
export const LOCAL_CORE_WORKER = "teak-core-local";

export const E2E_FILES_SIGNING_SECRET =
  "teak-e2e-files-signing-secret-local-only-0001";

/**
 * The environment for a local `wrangler` run on this checkout's stack: no
 * telemetry and this checkout's own dev registry. A token in the environment
 * may be a deploy one, so it is cleared; remote bindings (Workers AI and the
 * dev Vectorize index) use the developer's own `wrangler login`.
 */
export const localWranglerEnv = (
  env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv => ({
  ...env,
  CLOUDFLARE_API_TOKEN: "",
  WRANGLER_REGISTRY_PATH: WRANGLER_REGISTRY,
  WRANGLER_SEND_METRICS: "false",
});

interface DeployedContainer {
  class_name: string;
  image: string;
  image_build_context?: string;
  instance_type: string;
  max_instances: number;
  name: string;
}

interface DeployedWorker {
  compatibility_date: string;
  compatibility_flags: string[];
  containers: DeployedContainer[];
  d1_databases: {
    binding: string;
    database_name: string;
    migrations_dir: string;
  }[];
  durable_objects: { bindings: { class_name: string; name: string }[] };
  queues: {
    consumers: { dead_letter_queue?: string; queue: string }[];
    producers: { binding: string; queue: string }[];
  };
  ratelimits: unknown[];
  rules: unknown[];
  triggers: { crons: string[] };
  vars: Record<string, string>;
  workflows: { binding: string; class_name: string; name: string }[];
}

/**
 * The deployed Worker's config (apps/core-worker/wrangler.jsonc). The local
 * Worker takes its runtime, D1, Durable Objects, Workflows, queues, rate
 * limits and Cron Triggers from it, so a new Workflow or schedule runs
 * locally without another edit.
 */
const readDeployedWorker = (): DeployedWorker =>
  Bun.JSONC.parse(
    readFileSync(join(WORKER_DIR, "wrangler.jsonc"), "utf8")
  ) as DeployedWorker;

/** `teak-export` → `teak-local-export`, so local names never meet deployed ones. */
const localName = (name: string) => name.replace(/^teak-/, "teak-local-");

const FAKE_AI_WORKER = "teak-local-fake-ai";

/** The development Vectorize index, which the remote binding uses. */
const DEV_VECTOR_INDEX = "teak-dev-cards-0";

/** The development AI Gateway, so local traffic stays out of production's. */
const DEV_AI_GATEWAY = "teak-files-development";

export interface CoreWorkerOptions {
  /** Run the link fetcher and media renderer Containers in Docker. */
  containers: boolean;
  /**
   * `dev` keeps D1, the vaults, R2, KV and Workflow state between runs;
   * `e2e` starts empty.
   */
  kind: "dev" | "e2e";
  /** Workers AI, Browser Run and Vectorize as remote bindings. */
  remote: boolean;
}

/** What the backend half needs from the rest of the stack. */
export interface BackendOptions {
  /** The stack's web app, which links in answers open. */
  appOrigin: string;
  /** Where browsers load files from, when not the Worker's own origin. */
  filesBase?: string;
  /** Aborted when the stack stops: no Worker starts after it. */
  signal?: AbortSignal;
  /** The WorkOS emulator: its AuthKit client, API and key. */
  workos: { apiBaseUrl: string; apiKey: string; clientId: string };
}

/** The E2E stack's Core Worker: fakes only, fresh state. */
export const E2E_CORE_WORKER_OPTIONS: CoreWorkerOptions = {
  containers: false,
  kind: "e2e",
  remote: false,
};

/** Where a local Core Worker of this kind keeps its config and state. */
export const coreWorkerStateDir = (kind: CoreWorkerOptions["kind"]) =>
  join(STATE_ROOT, kind);

/**
 * The local Core Worker's config, and the fake services' Worker beside it.
 * It takes writes for every account, trusts the WorkOS emulator rather than
 * production's AuthKit, and opens `/internal` to the local admin token (the
 * dev seeds).
 */
export const coreWorkerConfigs = (
  ports: StackPorts,
  backend: BackendOptions,
  options: CoreWorkerOptions = E2E_CORE_WORKER_OPTIONS
) => {
  const deployed = readDeployedWorker();
  const compatibilityDate = deployed.compatibility_date;
  const urls = stackUrls(ports);
  const worker = {
    name: LOCAL_CORE_WORKER,
    main: join(WORKER_DIR, "src/index.ts"),
    compatibility_date: compatibilityDate,
    compatibility_flags: deployed.compatibility_flags,
    rules: deployed.rules,
    assets: {
      directory: join(WORKER_DIR, "assets"),
      binding: "ASSETS",
      run_worker_first: true,
    },
    r2_buckets: [
      { binding: "BUCKET", bucket_name: "teak-local-files" },
      { binding: "VAULT_BACKUPS", bucket_name: "teak-local-vault-backups" },
    ],
    d1_databases: deployed.d1_databases.map((database) => ({
      ...database,
      // Local D1 keys its file by this ID; it never names a real database.
      database_id: `${database.database_name}-local`,
      migrations_dir: join(WORKER_DIR, database.migrations_dir),
    })),
    kv_namespaces: [
      { binding: "LINK_PAGE_CACHE", id: "teak-local-link-page-cache" },
    ],
    durable_objects: {
      // Without Docker, the fake worker stands in for the link fetcher.
      bindings: deployed.durable_objects.bindings.map((binding) =>
        binding.name === "LINK_FETCHER" && !options.containers
          ? {
              name: binding.name,
              class_name: "FakeLinkFetcher",
              script_name: FAKE_AI_WORKER,
            }
          : binding
      ),
    },
    ...(options.containers
      ? {
          // The deployed Containers, built from this checkout, one each.
          containers: deployed.containers.map((container) => ({
            ...container,
            name: `${LOCAL_CORE_WORKER}-${container.class_name.toLowerCase()}`,
            image: join(WORKER_DIR, container.image),
            ...(container.image_build_context
              ? {
                  image_build_context: join(
                    WORKER_DIR,
                    container.image_build_context
                  ),
                }
              : {}),
            max_instances: 1,
          })),
        }
      : {}),
    migrations: [
      {
        tag: "local-v1",
        new_sqlite_classes: deployed.durable_objects.bindings.map(
          (binding) => binding.class_name
        ),
      },
    ],
    ratelimits: deployed.ratelimits,
    workflows: deployed.workflows.map((workflow) => ({
      ...workflow,
      name: localName(workflow.name),
    })),
    queues: {
      producers: deployed.queues.producers.map((producer) => ({
        ...producer,
        queue: localName(producer.queue),
      })),
      // Small, quick batches and few retries, so a test sees a message's
      // outcome in seconds rather than the deployed minutes.
      consumers: deployed.queues.consumers.map((consumer) => ({
        queue: localName(consumer.queue),
        max_batch_size: 10,
        max_batch_timeout: 1,
        max_retries: 3,
        ...(consumer.dead_letter_queue
          ? { dead_letter_queue: localName(consumer.dead_letter_queue) }
          : {}),
      })),
    },
    analytics_engine_datasets: [
      { binding: "AI_USAGE", dataset: "teak_local_ai_usage" },
    ],
    ...(options.remote
      ? {
          ai: { binding: "AI", remote: true },
          browser: { binding: "BROWSER", remote: true },
          vectorize: [
            {
              binding: "CARD_VECTORS_0",
              index_name: DEV_VECTOR_INDEX,
              remote: true,
            },
          ],
        }
      : {}),
    services: [
      ...(options.remote
        ? []
        : [
            { binding: "AI", service: FAKE_AI_WORKER },
            {
              binding: "CARD_VECTORS_0",
              entrypoint: "FakeVectorize",
              service: FAKE_AI_WORKER,
            },
          ]),
      // The Worker itself, where the backend runs a file or AI op.
      { binding: "CORE", entrypoint: "CoreOps", service: LOCAL_CORE_WORKER },
    ],
    images: { binding: "IMAGES" },
    triggers: { crons: deployed.triggers.crons },
    vars: {
      FILES_BASE: backend.filesBase ?? coreWorkerOrigin(ports),
      FILES_SIGNING_SECRET: E2E_FILES_SIGNING_SECRET,
      INBOUND_EMAIL_DOMAIN: "in.teakvault.com",
      API_PUBLIC_HOST: new URL(urls.appOrigin).hostname,
      MEDIA_RENDERER_INSTANCES: "1",
      LINK_FETCHER_INSTANCES: "1",
      MINIMUM_APPLE_APP_VERSION: deployed.vars.MINIMUM_APPLE_APP_VERSION,
      MINIMUM_ANDROID_APP_VERSION: deployed.vars.MINIMUM_ANDROID_APP_VERSION,
      TEAK_DEV_APP_URL: backend.appOrigin,
      WORKOS_CLIENT_ID: backend.workos.clientId,
      WORKOS_API_BASE_URL: backend.workos.apiBaseUrl,
      // The emulator's key: never a real WorkOS key in a local config.
      WORKOS_API_KEY: backend.workos.apiKey,
      // nosemgrep: codacy.yaml.security.hard-coded-tokens
      TEAK_API_ADMIN_TOKEN: LOCAL_ADMIN_TOKEN,
      ...(options.remote ? { AI_GATEWAY_ID: DEV_AI_GATEWAY } : {}),
    } as Record<string, string>,
  };
  const fakeAi = {
    name: FAKE_AI_WORKER,
    main: join(WORKER_DIR, "e2e/fakeAi.ts"),
    compatibility_date: compatibilityDate,
    durable_objects: {
      bindings: [{ name: "LINK_FETCHER", class_name: "FakeLinkFetcher" }],
    },
    migrations: [{ tag: "local-v1", new_sqlite_classes: ["FakeLinkFetcher"] }],
  };
  return { fakeAi, worker };
};

export interface RunningCoreWorker {
  child: ChildProcess;
  origin: string;
}

/** What starting the Worker runs and where it keeps state; tests pass fakes. */
export interface CoreWorkerRuntime {
  runCommand: typeof runCommand;
  spawn: typeof spawn;
  stateRoot: string;
}

const RUNTIME: CoreWorkerRuntime = { runCommand, spawn, stateRoot: STATE_ROOT };

/**
 * Applies the D1 migrations to the local database, then starts the local
 * Core Worker and the fake services' Worker beside it. An E2E run starts
 * from empty state; a dev run keeps it. Resolves once `wrangler dev` is
 * spawned; wait for `/__health` to know it answers.
 */
export const startCoreWorker = async (
  ports: StackPorts,
  log: NodeJS.WritableStream,
  options: CoreWorkerOptions,
  backend: BackendOptions,
  env: NodeJS.ProcessEnv = process.env,
  runtime: CoreWorkerRuntime = RUNTIME
): Promise<RunningCoreWorker> => {
  const stateDir = join(runtime.stateRoot, options.kind);
  if (options.kind === "e2e") {
    rmSync(stateDir, { force: true, recursive: true });
  }
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(WRANGLER_REGISTRY, { recursive: true });
  const { fakeAi, worker } = coreWorkerConfigs(ports, backend, options);
  const workerConfig = join(stateDir, "wrangler.json");
  const fakeAiConfig = join(stateDir, "fake-ai.wrangler.json");
  const persist = join(stateDir, "state");
  writeFileSync(workerConfig, `${JSON.stringify(worker, null, 2)}\n`);
  writeFileSync(fakeAiConfig, `${JSON.stringify(fakeAi, null, 2)}\n`);

  // The MCP card view the Worker serves from its assets (src/backend/mcp).
  const built = await runtime.runCommand(["bun", "run", "build:mcp-app"], {
    cwd: WORKER_DIR,
    env,
    timeoutMs: 120_000,
  });
  log.write(built.stdout);
  log.write(built.stderr);
  if (built.exitCode !== 0) {
    throw new Error("The MCP card view's build failed; see the stack log");
  }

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
      workerConfig,
      "--persist-to",
      persist,
    ],
    { cwd: WORKER_DIR, env: localWranglerEnv(env), timeoutMs: 120_000 }
  );
  log.write(migrated.stdout);
  log.write(migrated.stderr);
  if (migrated.exitCode !== 0) {
    throw new Error("The local D1 migrations failed; see the stack log");
  }
  // The stack stopped while the migrations ran; nothing would stop a Worker
  // spawned now.
  if (backend.signal?.aborted) {
    throw new Error("the stack stopped before the Core Worker started");
  }

  const child = runtime.spawn(
    "bunx",
    [
      "wrangler",
      "dev",
      "--config",
      workerConfig,
      "--config",
      fakeAiConfig,
      // `--local` turns remote bindings off.
      ...(options.remote ? [] : ["--local"]),
      "--ip",
      "127.0.0.1",
      "--port",
      String(ports.coreWorker),
      "--inspector-port",
      String(ports.coreWorkerInspector),
      "--persist-to",
      persist,
      "--show-interactive-dev-session=false",
      // `/__scheduled` runs a Cron Trigger tick on demand (the sweeps).
      "--test-scheduled",
    ],
    {
      cwd: WORKER_DIR,
      detached: true,
      // Its Workers find each other in this checkout's registry, and no
      // other checkout's Workers do.
      env: localWranglerEnv(env),
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream?.pipe(log, { end: false });
  }
  return { child, origin: coreWorkerOrigin(ports) };
};
