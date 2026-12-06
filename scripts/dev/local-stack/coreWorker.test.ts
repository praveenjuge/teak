import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import deployed from "../../../apps/core-worker/wrangler.jsonc";
import { LOCAL_ADMIN_TOKEN } from "../../lib/local-backend.ts";
import { slotPorts } from "../worktree-env.ts";
import {
  type BackendOptions,
  type CoreWorkerRuntime,
  coreWorkerConfigs,
  E2E_FILES_SIGNING_SECRET,
  localWranglerEnv,
  startCoreWorker,
  WRANGLER_REGISTRY,
} from "./coreWorker.ts";

const ROOT = join(import.meta.dir, "../../..");
const backend: BackendOptions = {
  appOrigin: "http://localhost:4000",
  workos: {
    apiBaseUrl: "http://localhost:4100",
    apiKey: "sk_test_default",
    clientId: "client_01LOCAL",
  },
};

interface Named {
  binding?: string;
  name?: string;
}

const bindingNames = (config: Record<string, unknown>): string[] => {
  const list = (value: unknown): Named[] =>
    Array.isArray(value) ? (value as Named[]) : [];
  const one = (value: unknown): Named[] =>
    value && typeof value === "object" ? [value as Named] : [];
  const queues = (config.queues ?? {}) as { producers?: unknown };
  const durableObjects = (config.durable_objects ?? {}) as {
    bindings?: unknown;
  };
  return [
    ...one(config.assets),
    ...one(config.ai),
    ...one(config.images),
    ...one(config.browser),
    ...list(config.r2_buckets),
    ...list(config.kv_namespaces),
    ...list(config.ratelimits),
    ...list(durableObjects.bindings),
    ...list(config.workflows),
    ...list(queues.producers),
    ...list(config.analytics_engine_datasets),
    ...list(config.vectorize),
    ...list(config.services),
  ]
    .map((entry) => entry.binding ?? entry.name ?? "")
    .filter(Boolean)
    .sort();
};

const LEFT_OUT: Record<string, string> = {
  BROWSER:
    "Browser Run needs a Cloudflare account; without it screenshots fail as they do when the service is down",
};

describe("coreWorkerConfigs matches the deployed Worker", () => {
  const { worker } = coreWorkerConfigs(slotPorts(3), backend);

  test("binds everything the deployed Worker binds", () => {
    const local = new Set(bindingNames(worker));
    const missing = bindingNames(deployed).filter(
      (name) => !(local.has(name) || name in LEFT_OUT)
    );
    expect(missing).toEqual([]);
    for (const name of Object.keys(LEFT_OUT)) {
      expect(bindingNames(deployed)).toContain(name);
      expect(local.has(name)).toBe(false);
    }
  });

  test("runs the same Workflow classes and cron schedules", () => {
    const classes = (config: { workflows?: { class_name: string }[] }) =>
      (config.workflows ?? []).map((flow) => flow.class_name).sort();
    expect(classes(worker)).toEqual(classes(deployed));
    expect(worker.triggers.crons).toEqual(deployed.triggers.crons);
  });

  test("names its Workflows and queues apart from the deployed ones", () => {
    const names = [
      ...worker.workflows.map((flow) => flow.name),
      ...worker.queues.producers.map((producer) => producer.queue),
      ...worker.queues.consumers.flatMap((consumer) => [
        consumer.queue,
        consumer.dead_letter_queue ?? "",
      ]),
    ].filter(Boolean);
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((name) => name.startsWith("teak-local-"))).toBe(true);
    // Every consumer's dead-letter queue is one the Worker also consumes.
    const consumed = new Set(worker.queues.consumers.map((c) => c.queue));
    for (const consumer of worker.queues.consumers) {
      if (consumer.dead_letter_queue) {
        expect(consumed.has(consumer.dead_letter_queue)).toBe(true);
      }
    }
  });
});

describe("coreWorkerConfigs keeps the local Worker local", () => {
  const ports = slotPorts(3);
  const { worker } = coreWorkerConfigs(ports, backend);

  test("keeps local D1 apart from any real database", () => {
    const [global] = worker.d1_databases;
    expect(global).toMatchObject({
      binding: "GLOBAL_DB",
      database_name: "teak-global",
      database_id: "teak-global-local",
    });
    expect(isAbsolute(global?.migrations_dir ?? "")).toBe(true);
  });

  test("binds itself for the backend's ops", () => {
    expect(worker.services).toContainEqual({
      binding: "CORE",
      entrypoint: "CoreOps",
      service: worker.name,
    });
  });

  test("names no account, routes or production WorkOS", () => {
    for (const key of ["account_id", "routes", "workers_dev", "exports"]) {
      expect(worker).not.toHaveProperty(key);
    }
    expect(worker.vars).toMatchObject({
      FILES_BASE: `http://127.0.0.1:${ports.coreWorker}`,
      FILES_SIGNING_SECRET: E2E_FILES_SIGNING_SECRET,
      // nosemgrep: codacy.yaml.security.hard-coded-tokens
      TEAK_API_ADMIN_TOKEN: LOCAL_ADMIN_TOKEN,
      TEAK_DEV_APP_URL: backend.appOrigin,
      WORKOS_API_BASE_URL: backend.workos.apiBaseUrl,
      WORKOS_API_KEY: backend.workos.apiKey,
      WORKOS_CLIENT_ID: backend.workos.clientId,
    });
    expect(worker.vars).not.toHaveProperty("WORKOS_AUTHKIT_DOMAIN");
    expect(worker.vars).not.toHaveProperty("POSTHOG_PROJECT_TOKEN");
  });
});

test("local Wrangler runs use no account and this checkout's registry", () => {
  expect(
    localWranglerEnv({ CLOUDFLARE_API_TOKEN: "token", PATH: "/bin" })
  ).toEqual({
    CLOUDFLARE_API_TOKEN: "",
    PATH: "/bin",
    WRANGLER_REGISTRY_PATH: WRANGLER_REGISTRY,
    WRANGLER_SEND_METRICS: "false",
  });
  expect(WRANGLER_REGISTRY).toBe(
    join(ROOT, ".agents/.state/wrangler-registry")
  );
});

test("startCoreWorker never spawns it when the stack stops while it migrates", async () => {
  const abort = new AbortController();
  const spawned: string[][] = [];
  const runtime: CoreWorkerRuntime = {
    stateRoot: mkdtempSync(join(tmpdir(), "teak-core-worker-test-")),
    runCommand: () => {
      abort.abort();
      return Promise.resolve({
        exitCode: 0,
        pid: 1,
        stderr: "",
        stdout: "",
        timedOut: false,
      });
    },
    spawn: ((command: string, args: string[]) => {
      spawned.push([command, ...args]);
      return { pid: 2, stdout: null, stderr: null };
    }) as unknown as CoreWorkerRuntime["spawn"],
  };
  const log = { write: () => true } as unknown as NodeJS.WritableStream;
  await expect(
    startCoreWorker(
      slotPorts(3),
      log,
      { containers: false, kind: "dev", remote: false },
      { ...backend, signal: abort.signal },
      {},
      runtime
    )
  ).rejects.toThrow("the stack stopped before the Core Worker started");
  expect(spawned).toEqual([]);
});
