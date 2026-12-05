import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  LOCAL_ADMIN_TOKEN,
  localWranglerEnv,
  readDeployedWorker,
  startTeakApi,
  type TeakApiRuntime,
  teakApiConfig,
  WRANGLER_REGISTRY,
} from "./teak-api.ts";

const ROOT = join(import.meta.dir, "../..");
const deployed = readDeployedWorker();
const workos = { clientId: "client_01LOCAL" };

describe("teakApiConfig", () => {
  test("runs the deployed Worker's code, runtime and bindings", () => {
    const config = teakApiConfig({ fresh: true, kind: "e2e", workos });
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
      { fresh: true, kind: "dev", workos },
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
      FEATURE: "on",
      MINIMUM_ANDROID_APP_VERSION: "1.0.99",
      MINIMUM_APPLE_APP_VERSION: "1.0.99",
      NEW_ACCOUNT_BACKEND: "cloudflare",
      TEAK_API_SERVES_WRITES: "true",
      WORKOS_CLIENT_ID: "client_01LOCAL",
    });
  });

  test("keeps local D1 apart from any real database", () => {
    const [global] = teakApiConfig({
      fresh: true,
      kind: "dev",
      workos,
    }).d1_databases;
    expect(global).toMatchObject({
      binding: "GLOBAL_DB",
      database_name: "teak-global",
      database_id: "teak-global-local",
    });
    expect(isAbsolute(global?.migrations_dir ?? "")).toBe(true);
  });

  test("names no account, routes or production client", () => {
    const config = teakApiConfig({ fresh: true, kind: "dev", workos });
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
      MINIMUM_ANDROID_APP_VERSION: "1.0.99",
      MINIMUM_APPLE_APP_VERSION: "1.0.99",
      NEW_ACCOUNT_BACKEND: "cloudflare",
      TEAK_API_SERVES_WRITES: "true",
      WORKOS_CLIENT_ID: "client_01LOCAL",
    });
  });

  test("takes writes locally only: the deployed Worker never does", () => {
    expect(deployed.vars).not.toHaveProperty("TEAK_API_SERVES_WRITES");
    expect(
      teakApiConfig({ fresh: true, kind: "e2e", workos }).vars
    ).toHaveProperty("TEAK_API_SERVES_WRITES", "true");
  });

  test("leaves writes to the routing table on a routed stack", () => {
    expect(
      teakApiConfig({ fresh: true, kind: "e2e", servesWrites: false, workos })
        .vars
    ).not.toHaveProperty("TEAK_API_SERVES_WRITES");
  });

  test("points the account copy at its Convex deployment, with the local token", () => {
    const copySource = {
      convexSiteUrl: "http://127.0.0.1:3211",
      rpcSecret: "e2e-derived-secret",
    };
    expect(
      teakApiConfig({ copySource, fresh: true, kind: "e2e", workos }).vars
    ).toEqual({
      CONVEX_SITE_URL: "http://127.0.0.1:3211",
      MINIMUM_ANDROID_APP_VERSION: "1.0.99",
      MINIMUM_APPLE_APP_VERSION: "1.0.99",
      NEW_ACCOUNT_BACKEND: "cloudflare",
      // nosemgrep: codacy.yaml.security.hard-coded-tokens
      TEAK_API_ADMIN_TOKEN: LOCAL_ADMIN_TOKEN,
      TEAK_API_SERVES_WRITES: "true",
      WORKFLOW_RPC_SECRET: "e2e-derived-secret",
      WORKOS_CLIENT_ID: "client_01LOCAL",
    });
    // Beside the shared deployment the secret stays out of the config.
    expect(
      teakApiConfig({
        copySource: { convexSiteUrl: "https://dev.convex.site" },
        fresh: false,
        kind: "dev",
        workos,
      }).vars
    ).not.toHaveProperty("WORKFLOW_RPC_SECRET");
  });

  test("signs file links with the local files Worker's secret, as local Convex does", () => {
    const files = {
      base: "http://127.0.0.1:4102",
      signingSecret: "local-files-secret",
    };
    expect(
      teakApiConfig({ files, fresh: true, kind: "e2e", workos }).vars
    ).toMatchObject({
      FILES_BASE: files.base,
      FILES_SIGNING_SECRET: files.signingSecret,
    });
    expect(
      teakApiConfig({ fresh: true, kind: "dev", workos }).vars
    ).not.toHaveProperty("FILES_SIGNING_SECRET");
  });

  test("binds the Core Worker's ops and background entrypoint to the local one, or leaves both unbound", () => {
    expect(
      teakApiConfig({
        coreWorker: "teak-files-e2e",
        fresh: true,
        kind: "e2e",
        workos: { ...workos, apiBaseUrl: "http://localhost:4100" },
      })
    ).toMatchObject({
      services: [
        { binding: "CORE", service: "teak-files-e2e" },
        {
          binding: "CORE_BACKGROUND",
          entrypoint: "TeakApiBackground",
          service: "teak-files-e2e",
        },
      ],
      vars: { WORKOS_API_BASE_URL: "http://localhost:4100" },
    });
    expect(
      teakApiConfig({ fresh: false, kind: "dev", workos }).services
    ).toEqual([]);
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
      { fresh: true, kind: "dev", workos },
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
        { fresh: true, kind: "dev", signal: abort.signal, workos },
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
        { fresh: true, kind: "dev", signal: abort.signal, workos },
        {},
        runtime
      )
    ).rejects.toThrow("the stack stopped before teak-api started");
    expect(spawned).toEqual([]);
  });
});
