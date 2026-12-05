import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  LOCAL_CORE_WORKER,
  LOCAL_TEAK_API_WORKER,
  localWranglerEnv,
  WRANGLER_REGISTRY,
} from "../teak-api.ts";
import {
  coreWorkerOrigin,
  E2E_EMAIL_INBOUND_SIGNING_SECRET,
  type StackPorts,
  stackUrls,
} from "./config.ts";

// The Core Worker on the local stack: `wrangler dev`, with Workflows, Queues,
// R2, KV, Durable Objects and Analytics Engine emulated by Miniflare, and
// teak-api (scripts/dev/teak-api.ts) on its service bindings.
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

export const E2E_FILES_SIGNING_SECRET =
  "teak-e2e-files-signing-secret-local-only-0001";

/**
 * Turns on the Workflows the ops report lists (src/ops.ts); nothing signs
 * with it locally.
 */
const LOCAL_WORKFLOW_RPC_ROOT_SECRET =
  "teak-e2e-workflow-rpc-root-secret-local-only-0001";

/** The local files origin and signing secret teak-api signs file links with. */
export const localFiles = (ports: StackPorts) => ({
  base: coreWorkerOrigin(ports),
  signingSecret: E2E_FILES_SIGNING_SECRET,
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
  durable_objects: { bindings: { class_name: string; name: string }[] };
  queues: {
    consumers: { dead_letter_queue?: string; queue: string }[];
    producers: { binding: string; queue: string }[];
  };
  ratelimits: unknown[];
  triggers: { crons: string[] };
  workflows: { binding: string; class_name: string; name: string }[];
}

/**
 * The deployed Worker's config (apps/core-worker/wrangler.jsonc). The local
 * Worker takes its runtime, Workflows, queues, rate limits and Cron Triggers
 * from it, so a new Workflow or schedule runs locally without another edit.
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
   * `dev` keeps its R2, KV and Workflow state between runs, beside the dev
   * vault; `e2e` starts empty.
   */
  kind: "dev" | "e2e";
  /** Workers AI, Browser Run and Vectorize as remote bindings. */
  remote: boolean;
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
 * Save by email goes to teak-api (`inboundTarget`,
 * apps/core-worker/src/email/target.ts) over its `InboundEmail` entrypoint,
 * and the edge proxy forwards the API to teak-api's origin.
 */
export const coreWorkerConfigs = (
  ports: StackPorts,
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
    assets: {
      directory: join(WORKER_DIR, "assets"),
      binding: "ASSETS",
      run_worker_first: true,
    },
    r2_buckets: [{ binding: "BUCKET", bucket_name: "teak-local-files" }],
    kv_namespaces: [
      { binding: "EDGE_IDENTITY", id: "teak-local-edge-identity" },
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
      // teak-api's workflow gateway: a run reads and writes its vault here.
      {
        binding: "TEAK_API_GATEWAY",
        entrypoint: "WorkflowGateway",
        service: LOCAL_TEAK_API_WORKER,
      },
      // The edge asks teak-api's routing table where each account goes, as
      // deployed; every local account is teak-api's own.
      {
        binding: "TEAK_API_EDGE",
        entrypoint: "EdgeRouter",
        service: LOCAL_TEAK_API_WORKER,
      },
      {
        binding: "TEAK_API_INBOUND",
        entrypoint: "InboundEmail",
        service: LOCAL_TEAK_API_WORKER,
      },
    ],
    images: { binding: "IMAGES" },
    triggers: { crons: deployed.triggers.crons },
    vars: {
      FILES_PUBLIC_ORIGIN: coreWorkerOrigin(ports),
      FILES_SIGNING_SECRET: E2E_FILES_SIGNING_SECRET,
      WORKFLOW_RPC_ROOT_SECRET: LOCAL_WORKFLOW_RPC_ROOT_SECRET,
      EMAIL_INBOUND_SIGNING_SECRET: E2E_EMAIL_INBOUND_SIGNING_SECRET,
      INBOUND_EMAIL_DOMAIN: "in.teakvault.com",
      API_PUBLIC_HOST: new URL(urls.appOrigin).hostname,
      API_UPSTREAM_ORIGIN: urls.apiOrigin,
      MEDIA_RENDERER_INSTANCES: "1",
      LINK_FETCHER_INSTANCES: "1",
      INBOUND_BACKEND: "teak-api",
      ...(options.remote ? { AI_GATEWAY_ID: DEV_AI_GATEWAY } : {}),
    },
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

/**
 * Starts the local Core Worker and the fake services' Worker beside it. An
 * E2E run starts from empty state; a dev run keeps it, beside the dev vault.
 */
export const startCoreWorker = (
  ports: StackPorts,
  log: NodeJS.WritableStream,
  options: CoreWorkerOptions,
  env: NodeJS.ProcessEnv = process.env
): RunningCoreWorker => {
  const stateDir = coreWorkerStateDir(options.kind);
  if (options.kind === "e2e") {
    rmSync(stateDir, { force: true, recursive: true });
  }
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(WRANGLER_REGISTRY, { recursive: true });
  const { fakeAi, worker } = coreWorkerConfigs(ports, options);
  const workerConfig = join(stateDir, "wrangler.json");
  const fakeAiConfig = join(stateDir, "fake-ai.wrangler.json");
  writeFileSync(workerConfig, `${JSON.stringify(worker, null, 2)}\n`);
  writeFileSync(fakeAiConfig, `${JSON.stringify(fakeAi, null, 2)}\n`);
  const child = spawn(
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
      join(stateDir, "state"),
      "--show-interactive-dev-session=false",
      "--test-scheduled",
    ],
    {
      cwd: WORKER_DIR,
      detached: true,
      // teak-api finds it in this checkout's registry, and no other
      // checkout's Workers do.
      env: localWranglerEnv(env),
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream?.pipe(log, { end: false });
  }
  return { child, origin: coreWorkerOrigin(ports) };
};
