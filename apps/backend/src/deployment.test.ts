import { test } from "bun:test";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DEFAULT_MINIMUM_APP_VERSIONS,
  isAppVersionBelow,
} from "@teak/shared/service/appVersions";
import { expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { unstable_readConfig } from "wrangler";
import rootPackageJson from "../../../package.json";
import packageJson from "../package.json";
import { aiRunOptions } from "./ai/aiGateway";
import { WORKFLOW_BINDINGS } from "./protocol";
import * as entrypoints from "./workflows/entrypoints";

const CONFIGS = [
  ["production", "../wrangler.jsonc"],
  ["self-host", "../self-host/wrangler.jsonc"],
] as const;

const baseImages = Effect.fnUntraced(function* (
  dockerfile: string
): Effect.fn.Return<string[], unknown> {
  return Array.from(
    (yield* Effect.promise(() =>
      Bun.file(resolve(import.meta.dir, dockerfile)).text()
    )).matchAll(/^FROM\s+(?:--\S+\s+)*(\S+)/gm),
    (match) => match[1] ?? ""
  );
});

it.live(
  "the container images build with the repo's pinned Bun on one Alpine",
  () =>
    Effect.gen(function* () {
      const bun = rootPackageJson.packageManager.replace(/^bun@/, "");
      const renderer = yield* baseImages("../container/Dockerfile");
      const fetcher = yield* baseImages("../fetcher/Dockerfile");
      expect(renderer[0]).toBe(`oven/bun:${bun}-alpine`);
      expect(fetcher[0]).toBe(`oven/bun:${bun}-alpine`);
      expect(fetcher[1]).toStartWith("alpine:");
      expect(fetcher).toEqual(renderer);
    })
);

it("only file reads are cached, and a deploy keeps their copies", () => {
  for (const [, path] of CONFIGS) {
    const { cache, exports } = unstable_readConfig({
      config: resolve(import.meta.dir, path),
    });
    expect(cache).toEqual({ enabled: false, cross_version_cache: true });
    expect(
      Object.entries(exports ?? {}).filter(([, entry]) => "cache" in entry)
    ).toEqual([
      ["FileReads", { type: "worker", cache: { enabled: true } }] as never,
    ]);
  }
});

it("the production worker keeps its existing container apps", () => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, "../wrangler.jsonc"),
  });
  expect(config.name).toBe("teak-backend");
  expect(config.containers?.map((container) => container.name)).toEqual([
    "teak-files-proxy-mediarenderer",
    "teak-files-proxy-linkfetcher",
  ]);
});

it("only the production worker reports errors to PostHog and uses teak-files-prod", () => {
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
it("the production worker keeps Issues on and signed links out of its logs", () => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, "../wrangler.jsonc"),
  });
  expect(config.observability?.issues?.enabled).toBe(true);
  expect(config.observability?.redact_query_string).toBe(true);
});

test.each(CONFIGS)("the %s worker traces every invocation", (_name, path) => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, path),
  });
  expect(config.observability?.traces).toEqual({
    enabled: true,
    head_sampling_rate: 1,
  });
});

it("dev:local sends nothing to PostHog", () => {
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

it.live("the self-host config names nothing of Teak's own deployment", () =>
  Effect.gen(function* () {
    const source = yield* Effect.promise(() =>
      Bun.file(resolve(import.meta.dir, "../self-host/wrangler.jsonc")).text()
    );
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
  })
);

it("the self-host config sends Workers AI calls through the default gateway", () => {
  const config = readWorkerConfig("../self-host/wrangler.jsonc");
  expect(
    aiRunOptions({ AI_GATEWAY_ID: String(config.vars.AI_GATEWAY_ID) })
  ).toEqual({ gateway: { collectLog: false, id: "default", skipCache: true } });
});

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

it("the production worker names its own public origin", () => {
  expect(readWorkerConfig("../wrangler.jsonc").vars.FILES_BASE).toBe(
    "https://files.teakvault.com"
  );
});

test("no app version the backend can't serve gets past the update screen", () => {
  const { vars } = readWorkerConfig("../wrangler.jsonc");
  expect(
    isAppVersionBelow(
      String(vars.MINIMUM_APPLE_APP_VERSION),
      DEFAULT_MINIMUM_APP_VERSIONS.apple
    )
  ).toBe(false);
  expect(
    isAppVersionBelow(
      String(vars.MINIMUM_ANDROID_APP_VERSION),
      DEFAULT_MINIMUM_APP_VERSIONS.android
    )
  ).toBe(false);
});

// Background work runs three ways: a vault's own outbox and alarm, Workflows,
// and Queues for storage events and file deletions only.
test.each(CONFIGS)(
  "the %s worker's queues carry storage events and deletions only",
  (_name, path) => {
    const { queues } = unstable_readConfig({
      config: resolve(import.meta.dir, path),
    });
    const used = [
      ...(queues.producers ?? []).map(({ queue }) => queue),
      ...(queues.consumers ?? []).map(({ queue }) => queue),
    ];
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((queue) => !/r2-events|delet/.test(queue))).toEqual([]);
  }
);
