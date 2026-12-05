import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  LOCAL_ADMIN_TOKEN,
  LOCAL_CORE_WORKER,
  LOCAL_TEAK_API_WORKER,
  localWranglerEnv,
  readDeployedWorker,
  startTeakApi,
  type TeakApiRuntime,
  teakApiConfig,
  WRANGLER_REGISTRY,
} from "./teak-api.ts";

const ROOT = join(import.meta.dir, "../..");
const deployed = readDeployedWorker();
const workos = {
  apiBaseUrl: "http://localhost:4100",
  apiKey: "sk_test_default",
  clientId: "client_01LOCAL",
};
const files = {
  base: "http://127.0.0.1:4102",
  signingSecret: "local-files-secret",
};
const appOrigin = "http://localhost:4000";
const options = { appOrigin, files, kind: "e2e" as const, workos };

/** Every var the local Worker sets on top of the deployed ones. */
const LOCAL_VARS = {
  FILES_BASE: files.base,
  FILES_SIGNING_SECRET: files.signingSecret,
  // nosemgrep: codacy.yaml.security.hard-coded-tokens
  TEAK_API_ADMIN_TOKEN: LOCAL_ADMIN_TOKEN,
  TEAK_API_SERVES_WRITES: "true",
  TEAK_DEV_APP_URL: appOrigin,
  WORKOS_API_BASE_URL: workos.apiBaseUrl,
  WORKOS_API_KEY: workos.apiKey,
  WORKOS_CLIENT_ID: workos.clientId,
};

describe("teakApiConfig", () => {
  test("runs the deployed Worker's code, runtime and bindings", () => {
    const config = teakApiConfig(options);
    expect(config.main).toBe(join(ROOT, "apps/api-worker/src/index.ts"));
    for (const key of [
      "compatibility_date",
      "compatibility_flags",
      "durable_objects",
      "exports",
      "rules",
    ]) {
      expect(config).toHaveProperty(key, deployed[key]);
    }
  });

  test("carries a binding or var the deployed Worker gains", () => {
    const config = teakApiConfig(
      { ...options, kind: "dev" },
      {
        ...deployed,
        kv_namespaces: [{ binding: "CACHE", id: "abc" }],
        vars: { ...deployed.vars, FEATURE: "on" },
      }
    );
    expect(config).toHaveProperty("kv_namespaces", [
      { binding: "CACHE", id: "abc" },
    ]);
    expect(config.vars).toEqual({
      ...LOCAL_VARS,
      FEATURE: "on",
      MINIMUM_ANDROID_APP_VERSION: "1.0.99",
      MINIMUM_APPLE_APP_VERSION: "1.0.99",
      NEW_ACCOUNT_BACKEND: "cloudflare",
    });
  });

  test("keeps local D1 apart from any real database", () => {
    const [global] = teakApiConfig(options).d1_databases;
    expect(global).toMatchObject({
      binding: "GLOBAL_DB",
      database_name: "teak-global",
      database_id: "teak-global-local",
    });
    expect(isAbsolute(global?.migrations_dir ?? "")).toBe(true);
  });

  test("names no account, routes or production client", () => {
    const config = teakApiConfig(options);
    for (const key of [
      "account_id",
      "routes",
      "workers_dev",
      "preview_urls",
      "observability",
    ]) {
      expect(config).not.toHaveProperty(key);
    }
    expect(config.vars).toEqual({
      ...LOCAL_VARS,
      MINIMUM_ANDROID_APP_VERSION: "1.0.99",
      MINIMUM_APPLE_APP_VERSION: "1.0.99",
      NEW_ACCOUNT_BACKEND: "cloudflare",
    });
    expect(config.vars).not.toHaveProperty("WORKOS_AUTHKIT_DOMAIN");
  });

  test("takes writes locally only: the deployed Worker never does", () => {
    expect(deployed.vars).not.toHaveProperty("TEAK_API_SERVES_WRITES");
    expect(teakApiConfig(options).vars).toHaveProperty(
      "TEAK_API_SERVES_WRITES",
      "true"
    );
  });

  test("binds the Core Worker's ops and background entrypoint to the local one", () => {
    expect(teakApiConfig(options)).toMatchObject({
      name: LOCAL_TEAK_API_WORKER,
      services: [
        { binding: "CORE", service: LOCAL_CORE_WORKER },
        {
          binding: "CORE_BACKGROUND",
          entrypoint: "TeakApiBackground",
          service: LOCAL_CORE_WORKER,
        },
      ],
    });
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

describe("startTeakApi", () => {
  const ports = { teakApi: 4999, teakApiInspector: 4998 };
  const log = { write: () => true } as unknown as NodeJS.WritableStream;

  const fakeRuntime = (onMigrate: () => void = () => undefined) => {
    const spawned: string[][] = [];
    const runtime: TeakApiRuntime = {
      stateRoot: mkdtempSync(join(tmpdir(), "teak-api-test-")),
      runCommand: () => {
        onMigrate();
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
      }) as unknown as TeakApiRuntime["spawn"],
    };
    return { runtime, spawned };
  };

  test("starts wrangler dev once the migrations apply", async () => {
    const { runtime, spawned } = fakeRuntime();
    const api = await startTeakApi(
      ports,
      log,
      { ...options, kind: "dev" },
      {},
      runtime
    );
    expect(api.origin).toBe("http://127.0.0.1:4999");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.slice(0, 3)).toEqual(["bunx", "wrangler", "dev"]);
  });

  test("never spawns it when the stack stops while it migrates", async () => {
    const abort = new AbortController();
    const { runtime, spawned } = fakeRuntime(() => abort.abort());
    await expect(
      startTeakApi(
        ports,
        log,
        { ...options, kind: "dev", signal: abort.signal },
        {},
        runtime
      )
    ).rejects.toThrow("the stack stopped before teak-api started");
    expect(spawned).toEqual([]);
  });

  test("never spawns it when the stack already stopped", async () => {
    const abort = new AbortController();
    abort.abort();
    const { runtime, spawned } = fakeRuntime();
    await expect(
      startTeakApi(
        ports,
        log,
        { ...options, kind: "dev", signal: abort.signal },
        {},
        runtime
      )
    ).rejects.toThrow("the stack stopped before teak-api started");
    expect(spawned).toEqual([]);
  });
});
