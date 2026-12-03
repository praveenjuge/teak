import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { teakApiConfig } from "./teak-api.ts";

const ROOT = join(import.meta.dir, "../..");
// The keys both configs share.
const deployed = Bun.JSONC.parse(
  readFileSync(join(ROOT, "apps/api-worker/wrangler.jsonc"), "utf8")
) as ReturnType<typeof teakApiConfig>;

const workos = { clientId: "client_01LOCAL" };

describe("teakApiConfig", () => {
  test("runs the deployed Worker's code, runtime and bindings", () => {
    const config = teakApiConfig({ fresh: true, kind: "e2e", workos });
    expect(config.main).toBe(join(ROOT, "apps/api-worker/src/index.ts"));
    expect(config.compatibility_date).toBe(deployed.compatibility_date);
    expect(config.compatibility_flags).toEqual(deployed.compatibility_flags);
    expect(config.durable_objects).toEqual(deployed.durable_objects);
    expect(config.exports).toEqual(deployed.exports);
    expect(config.rules).toEqual(deployed.rules);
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
    expect(config).not.toHaveProperty("account_id");
    expect(config).not.toHaveProperty("routes");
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
