import { describe, expect, test } from "bun:test";
import { isAbsolute, join } from "node:path";
import {
  localWranglerEnv,
  readDeployedWorker,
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
    expect(config.vars).toEqual({ WORKOS_CLIENT_ID: "client_01LOCAL" });
  });

  test("binds CORE to the local Core Worker, or leaves it unbound", () => {
    expect(
      teakApiConfig({
        coreWorker: "teak-files-e2e",
        fresh: true,
        kind: "e2e",
        workos: { ...workos, apiBaseUrl: "http://localhost:4100" },
      })
    ).toMatchObject({
      services: [{ binding: "CORE", service: "teak-files-e2e" }],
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
