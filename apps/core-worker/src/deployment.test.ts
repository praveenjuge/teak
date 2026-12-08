import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { WORKFLOW_BINDINGS } from "@teak/files-protocol";
import { unstable_readConfig } from "wrangler";
import rootPackageJson from "../../../package.json";
import packageJson from "../package.json";
import { aiRunOptions } from "./ai/aiGateway";
import { MAX_DELIVERIES } from "./queues/aiBackfill";
import * as entrypoints from "./workflows/entrypoints";

const CONFIGS = [
  ["production", "../wrangler.jsonc"],
  ["self-host", "../self-host/wrangler.jsonc"],
] as const;

const baseImages = async (dockerfile: string): Promise<string[]> =>
  Array.from(
    (await Bun.file(resolve(import.meta.dir, dockerfile)).text()).matchAll(
      /^FROM\s+(?:--\S+\s+)*(\S+)/gm
    ),
    (match) => match[1] ?? ""
  );

test("the container images build with the repo's pinned Bun on one Alpine", async () => {
  const bun = rootPackageJson.packageManager.replace(/^bun@/, "");
  const renderer = await baseImages("../container/Dockerfile");
  const fetcher = await baseImages("../fetcher/Dockerfile");
  expect(renderer[0]).toBe(`oven/bun:${bun}-alpine`);
  expect(fetcher[0]).toBe(`oven/bun:${bun}-alpine`);
  expect(fetcher[1]).toStartWith("alpine:");
  expect(fetcher).toEqual(renderer);
});

// The Worker was renamed in place (from teak-files-proxy, then
// teak-files-prod). Its container apps keep their old names, and a deploy
// that asks for new ones fails.
test("the production worker keeps its existing container apps", () => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, "../wrangler.jsonc"),
  });
  expect(config.name).toBe("core-worker");
  expect(config.containers?.map((container) => container.name)).toEqual([
    "teak-files-proxy-mediarenderer",
    "teak-files-proxy-linkfetcher",
  ]);
});

test("only the production worker reports errors to PostHog and uses teak-files-prod", () => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, "../wrangler.jsonc"),
  });
  expect(String(config.vars.POSTHOG_PROJECT_TOKEN)).toStartWith("phc_");
  expect(config.r2_buckets[0]).toEqual({
    binding: "BUCKET",
    bucket_name: "teak-files-prod",
  });
  expect(config.containers?.[0]?.max_instances).toBe(
    Number(config.vars.MEDIA_RENDERER_INSTANCES)
  );
  expect(config.containers?.[1]?.max_instances).toBe(
    Number(config.vars.LINK_FETCHER_INSTANCES)
  );
});

// Each Workers Builds deploy resets these to what the config says, so a
// dropped key turns Issues off or puts signed links back in the logs.
test("the production worker keeps Issues on and signed links out of its logs", () => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, "../wrangler.jsonc"),
  });
  expect(config.observability?.issues?.enabled).toBe(true);
  expect(config.observability?.redact_query_string).toBe(true);
});

// `observability.enabled` turns on logs only, so tracing needs its own key,
// and a deploy without it turns tracing off.
test.each(CONFIGS)("the %s worker traces every invocation", (_name, path) => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, path),
  });
  expect(config.observability?.traces).toEqual({
    enabled: true,
    head_sampling_rate: 1,
  });
});

test("the AI backfill queue delivers a message MAX_DELIVERIES times", () => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, "../wrangler.jsonc"),
  });
  const consumer = config.queues.consumers?.find(
    (entry) => entry.queue === "teak-ai-backfill"
  );
  expect((consumer?.max_retries ?? 0) + 1).toBe(MAX_DELIVERIES);
});

test("dev:local sends nothing to PostHog", () => {
  const { values } = parseArgs({
    args: packageJson.scripts["dev:local"].split(" ").slice(2),
    options: {
      remote: { type: "boolean" },
      var: { type: "string", multiple: true },
    },
  });
  expect(values.var).toContain("POSTHOG_PROJECT_TOKEN:");
});

const readWorkerConfig = (path: string) =>
  unstable_readConfig({ config: resolve(import.meta.dir, path) });

test("the self-host config names nothing of Teak's own deployment", async () => {
  const source = await Bun.file(
    resolve(import.meta.dir, "../self-host/wrangler.jsonc")
  ).text();
  expect(source).not.toMatch(/teakvault|authkit\.app|phc_/);
  const config = readWorkerConfig("../self-host/wrangler.jsonc");
  expect(config.account_id).toBeUndefined();
  expect(config.routes).toEqual([]);
  expect(config.workers_dev).toBe(true);
  expect(config.kv_namespaces.map((namespace) => namespace.id)).toEqual([
    undefined,
    undefined,
  ]);
  expect(Object.keys(config.vars).sort()).toEqual([
    "AI_GATEWAY_ID",
    "LINK_FETCHER_INSTANCES",
    "MAX_BODY_BYTES",
    "MEDIA_RENDERER_INSTANCES",
  ]);
  expect(
    config.containers?.map((container) => container.max_instances)
  ).toEqual([
    Number(config.vars.MEDIA_RENDERER_INSTANCES),
    Number(config.vars.LINK_FETCHER_INSTANCES),
  ]);
});

test("the self-host config sends Workers AI calls through the default gateway", () => {
  const config = readWorkerConfig("../self-host/wrangler.jsonc");
  expect(
    aiRunOptions({ AI_GATEWAY_ID: String(config.vars.AI_GATEWAY_ID) })
  ).toEqual({ gateway: { collectLog: false, id: "default", skipCache: true } });
});

// Each workflow runs under the binding WORKFLOW_BINDINGS names, in every
// config the Worker is deployed from.
test.each(CONFIGS)(
  "the %s config binds each workflow by its protocol name",
  (_name, path) => {
    const config = unstable_readConfig({
      config: resolve(import.meta.dir, path),
    });
    expect(config.workflows.map((workflow) => workflow.binding).sort()).toEqual(
      Object.values(WORKFLOW_BINDINGS).sort()
    );
    for (const workflow of config.workflows) {
      expect(entrypoints).toHaveProperty(workflow.class_name);
    }
  }
);

test("the production worker names its own public origin", () => {
  // The Worker signs its image URLs to this origin, and has no default.
  expect(readWorkerConfig("../wrangler.jsonc").vars.FILES_BASE).toBe(
    "https://files.teakvault.com"
  );
});
