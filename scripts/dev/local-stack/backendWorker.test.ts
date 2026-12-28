import { isAbsolute, join } from "node:path";
import { describe, expect, it, test } from "@teak/shared/testing/effectTest";
import { Effect, Fiber, FileSystem, Layer, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import deployed from "../../../apps/backend/wrangler.jsonc";
import { LOCAL_ADMIN_TOKEN } from "../../lib/local-backend.ts";
import { ScriptServices } from "../../lib/runtime.ts";
import { slotPorts } from "../worktree-env.ts";
import {
  type BackendOptions,
  backendWorkerConfigs,
  type DeployedWorker,
  E2E_FILES_SIGNING_SECRET,
  localWranglerEnv,
  startBackendWorker,
  WRANGLER_REGISTRY,
} from "./backendWorker.ts";
import { StackLog } from "./stackLog.ts";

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

describe("backendWorkerConfigs matches the deployed Worker", () => {
  const { worker } = backendWorkerConfigs(
    deployed as unknown as DeployedWorker,
    slotPorts(3),
    backend
  );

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
    const consumed = new Set(worker.queues.consumers.map((c) => c.queue));
    for (const consumer of worker.queues.consumers) {
      if (consumer.dead_letter_queue) {
        expect(consumed.has(consumer.dead_letter_queue)).toBe(true);
      }
    }
  });
});

describe("backendWorkerConfigs keeps the local Worker local", () => {
  const ports = slotPorts(3);
  const { worker } = backendWorkerConfigs(
    deployed as unknown as DeployedWorker,
    ports,
    backend
  );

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
      FILES_BASE: `http://127.0.0.1:${ports.backendWorker}`,
      FILES_SIGNING_SECRET: E2E_FILES_SIGNING_SECRET,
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

test("only a stack with no Container to fetch pages skips fetching them", () => {
  const paused = (kind: "dev" | "e2e", containers: boolean) =>
    backendWorkerConfigs(
      deployed as unknown as DeployedWorker,
      slotPorts(3),
      backend,
      { containers, kind, remote: false }
    ).worker.vars.LINK_FETCH_PAUSED;
  expect(paused("e2e", false)).toBe("true");
  expect(paused("e2e", true)).toBeUndefined();
  expect(paused("dev", false)).toBeUndefined();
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

/**
 * A spawner that records every command and leaves `wrangler d1 migrations`
 * running until it is interrupted; everything else exits 0 at once.
 */
const recordingSpawner = (spawned: string[][], migrating: () => void) =>
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        const standard = command as unknown as {
          command: string;
          args: string[];
        };
        const argv = [standard.command, ...standard.args];
        spawned.push(argv);
        const migrate = argv.includes("migrations");
        if (migrate) {
          migrating();
        }
        const exitCode = migrate
          ? Effect.never
          : Effect.succeed(ChildProcessSpawner.ExitCode(0));
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode,
          exitStatus: Effect.never,
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: undefined as never,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => undefined as never,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        } as never);
      })
    )
  );

it.live(
  "startBackendWorker never spawns it when the stack stops while it migrates",
  () =>
    Effect.gen(function* () {
      const spawned: string[][] = [];
      const fs = yield* FileSystem.FileSystem;
      const stateRoot = yield* fs.makeTempDirectoryScoped({
        prefix: "teak-backend-test-",
      });
      let markMigrating: () => void = () => undefined;
      const migrating = new Promise<void>((resolve) => {
        markMigrating = resolve;
      });
      const fiber = yield* startBackendWorker(
        slotPorts(3),
        { containers: false, kind: "dev", remote: false },
        backend,
        {},
        stateRoot
      ).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.merge(
            recordingSpawner(spawned, () => markMigrating()),
            StackLog.discard
          )
        ),
        Effect.forkChild
      );
      yield* Effect.promise(() => migrating);
      yield* Fiber.interrupt(fiber);
      expect(spawned.some((argv) => argv.includes("migrations"))).toBe(true);
      expect(spawned.some((argv) => argv.includes("dev"))).toBe(false);
    }).pipe(Effect.provide(ScriptServices))
);
