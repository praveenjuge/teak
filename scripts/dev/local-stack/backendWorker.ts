import { join } from "node:path";
import { Data, Effect, FileSystem } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { LOCAL_ADMIN_TOKEN } from "../../lib/local-backend.ts";
import { readJsonc } from "../../repo/files.ts";
import { runCommand } from "../proc.ts";
import { backendWorkerOrigin, type StackPorts, stackUrls } from "./config.ts";
import { StackLog } from "./stackLog.ts";

const ROOT = join(import.meta.dir, "../../..");
const WORKER_DIR = join(ROOT, "apps/backend");
const STATE_ROOT = join(ROOT, ".agents/.state/backend");

export class BackendWorkerStartFailed extends Data.TaggedError(
  "BackendWorkerStartFailed"
)<{ readonly message: string; readonly cause?: unknown }> {}

/**
 * This checkout's own Wrangler dev registry, which `wrangler dev` sessions
 * use to find each other's bindings. The default registry is shared by every
 * checkout on the machine, where a Worker name like the local backend's
 * would match another checkout's.
 */
export const WRANGLER_REGISTRY = join(ROOT, ".agents/.state/wrangler-registry");

export const LOCAL_BACKEND_WORKER = "teak-backend-local";

export const E2E_FILES_SIGNING_SECRET =
  "teak-e2e-files-signing-secret-local-only-0001";

/**
 * The environment for a local `wrangler` run on this checkout's stack: no
 * telemetry and this checkout's own dev registry. A token in the environment
 * may be a deploy one, so it is cleared; remote bindings (Workers AI and the
 * dev Vectorize index) use the developer's own `wrangler login`.
 */
export const localWranglerEnv = (
  env: Record<string, string | undefined>
): Record<string, string | undefined> => ({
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

export interface DeployedWorker {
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

/** apps/backend/wrangler.jsonc, the deployed Worker's config. */
export const readDeployedWorker = readJsonc(
  join(WORKER_DIR, "wrangler.jsonc")
).pipe(
  Effect.map((parsed) => parsed as DeployedWorker),
  Effect.mapError(
    (cause) =>
      new BackendWorkerStartFailed({
        message: `Couldn't read apps/backend/wrangler.jsonc: ${cause.message}`,
        cause,
      })
  )
);

const localName = (name: string) => name.replace(/^teak-/, "teak-local-");

const FAKE_AI_WORKER = "teak-local-fake-ai";

/** The fake worker's stand-ins for the Containers, by binding. */
const FAKE_CONTAINER_CLASSES: Record<string, string> = {
  LINK_FETCHER: "FakeLinkFetcher",
  MEDIA_RENDERER: "FakeMediaRenderer",
};

const DEV_VECTOR_INDEX = "teak-dev-cards-0";

const DEV_AI_GATEWAY = "teak-files-development";

export interface BackendWorkerOptions {
  containers: boolean;
  kind: "dev" | "e2e";
  remote: boolean;
}

export interface BackendOptions {
  appOrigin: string;
  /** The Effect DevTools relay's origin, when `bun run dev` runs one. */
  devTools?: string;
  filesBase?: string;
  workos: { apiBaseUrl: string; apiKey: string; clientId: string };
}

export const E2E_BACKEND_WORKER_OPTIONS: BackendWorkerOptions = {
  containers: false,
  kind: "e2e",
  remote: false,
};

export const backendWorkerStateDir = (kind: BackendWorkerOptions["kind"]) =>
  join(STATE_ROOT, kind);

export const backendWorkerConfigs = (
  deployed: DeployedWorker,
  ports: StackPorts,
  backend: BackendOptions,
  options: BackendWorkerOptions = E2E_BACKEND_WORKER_OPTIONS
) => {
  const compatibilityDate = deployed.compatibility_date;
  const urls = stackUrls(ports);
  const worker = {
    name: LOCAL_BACKEND_WORKER,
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
      // Without Docker, the fake worker stands in for both Containers.
      bindings: deployed.durable_objects.bindings.map((binding) => {
        const fake = options.containers
          ? undefined
          : FAKE_CONTAINER_CLASSES[binding.name];
        return fake
          ? {
              name: binding.name,
              class_name: fake,
              script_name: FAKE_AI_WORKER,
            }
          : binding;
      }),
    },
    ...(options.containers
      ? {
          containers: deployed.containers.map((container) => ({
            ...container,
            name: `${LOCAL_BACKEND_WORKER}-${container.class_name.toLowerCase()}`,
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
      { binding: "CORE", entrypoint: "CoreOps", service: LOCAL_BACKEND_WORKER },
    ],
    images: { binding: "IMAGES" },
    triggers: { crons: deployed.triggers.crons },
    vars: {
      FILES_BASE: backend.filesBase ?? backendWorkerOrigin(ports),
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
      TEAK_API_ADMIN_TOKEN: LOCAL_ADMIN_TOKEN,
      ...(options.remote ? { AI_GATEWAY_ID: DEV_AI_GATEWAY } : {}),
      // No Container fetches pages there, and a link's run would wait out 75
      // seconds of retries before it went on without one.
      ...(options.kind === "e2e" && !options.containers
        ? { LINK_FETCH_PAUSED: "true" }
        : {}),
      ...(backend.devTools ? { TEAK_DEVTOOLS_URL: backend.devTools } : {}),
    } as Record<string, string>,
  };
  const fakeAi = {
    name: FAKE_AI_WORKER,
    main: join(WORKER_DIR, "e2e/fakeAi.ts"),
    compatibility_date: compatibilityDate,
    durable_objects: {
      bindings: [
        { name: "LINK_FETCHER", class_name: "FakeLinkFetcher" },
        { name: "MEDIA_RENDERER", class_name: "FakeMediaRenderer" },
      ],
    },
    migrations: [
      { tag: "local-v1", new_sqlite_classes: ["FakeLinkFetcher"] },
      { tag: "local-v2", new_sqlite_classes: ["FakeMediaRenderer"] },
    ],
  };
  return { fakeAi, worker };
};

export interface RunningBackendWorker {
  handle: ChildProcessSpawner.ChildProcessHandle;
  origin: string;
}

export const startBackendWorker = Effect.fn("startBackendWorker")(function* (
  ports: StackPorts,
  options: BackendWorkerOptions,
  backend: BackendOptions,
  env: Record<string, string | undefined> = process.env,
  stateRoot: string = STATE_ROOT
) {
  const fs = yield* FileSystem.FileSystem;
  const log = yield* StackLog;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const stateDir = join(stateRoot, options.kind);
  if (options.kind === "e2e") {
    yield* fs.remove(stateDir, { force: true, recursive: true });
  }
  yield* fs.makeDirectory(stateDir, { recursive: true });
  yield* fs.makeDirectory(WRANGLER_REGISTRY, { recursive: true });
  const { fakeAi, worker } = backendWorkerConfigs(
    yield* readDeployedWorker,
    ports,
    backend,
    options
  );
  const workerConfig = join(stateDir, "wrangler.json");
  const fakeAiConfig = join(stateDir, "fake-ai.wrangler.json");
  const persist = join(stateDir, "state");
  yield* fs.writeFileString(
    workerConfig,
    `${JSON.stringify(worker, null, 2)}\n`
  );
  yield* fs.writeFileString(
    fakeAiConfig,
    `${JSON.stringify(fakeAi, null, 2)}\n`
  );

  const step = Effect.fnUntraced(function* (
    command: string[],
    commandEnv: Record<string, string | undefined>,
    failure: string
  ) {
    const result = yield* runCommand(command, {
      cwd: WORKER_DIR,
      env: commandEnv,
      timeoutMs: 120_000,
    });
    yield* log.write(result.stdout);
    yield* log.write(result.stderr);
    if (result.exitCode !== 0) {
      return yield* new BackendWorkerStartFailed({ message: failure });
    }
  });
  yield* step(
    ["bun", "run", "build:mcp-app"],
    env,
    "The MCP card view's build failed; see the stack log"
  );
  yield* step(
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
    localWranglerEnv(env),
    "The local D1 migrations failed; see the stack log"
  );

  // A stack stopped while the migrations ran interrupts this fiber, so a
  // Worker is never spawned after it.
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      "bunx",
      [
        "wrangler",
        "dev",
        "--config",
        workerConfig,
        "--config",
        fakeAiConfig,
        ...(options.remote ? [] : ["--local"]),
        "--ip",
        "127.0.0.1",
        "--port",
        String(ports.backendWorker),
        "--inspector-port",
        String(ports.backendWorkerInspector),
        "--persist-to",
        persist,
        "--show-interactive-dev-session=false",
        "--test-scheduled",
      ],
      {
        cwd: WORKER_DIR,
        detached: true,
        env: localWranglerEnv(env),
        extendEnv: false,
        killSignal: "SIGINT",
        forceKillAfter: "15 seconds",
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      }
    )
  );
  yield* log.follow(handle.all);
  return {
    handle,
    origin: backendWorkerOrigin(ports),
  } satisfies RunningBackendWorker;
});
