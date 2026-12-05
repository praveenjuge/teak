import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import deployed from "../../../apps/core-worker/wrangler.jsonc";
import { slotPorts } from "../worktree-env.ts";
import { coreWorkerOrigin } from "./config.ts";
import { coreWorkerConfigs } from "./coreWorker.ts";

describe("coreWorkerConfigs", () => {
  test("serves files from a host the API proxy leaves alone", () => {
    const ports = slotPorts(3);
    const { vars } = coreWorkerConfigs(ports).worker;
    expect(vars.API_PUBLIC_HOST).toBe("localhost");
    expect(new URL(coreWorkerOrigin(ports)).hostname).not.toBe(
      vars.API_PUBLIC_HOST
    );
  });

  test("reads the getting-started files through the Worker, as deployed", () => {
    const { assets } = coreWorkerConfigs(slotPorts(3)).worker;
    expect(assets).toMatchObject({ binding: "ASSETS", run_worker_first: true });
    expect(
      existsSync(join(assets.directory, "onboarding/coral-lily.webp"))
    ).toBe(true);
  });

  test("sends Save by email to teak-api only on a stack that runs it", () => {
    const convex = coreWorkerConfigs(slotPorts(3)).worker;
    expect(convex.vars).not.toHaveProperty("INBOUND_BACKEND");
    expect(convex.services.map((service) => service.binding)).not.toContain(
      "TEAK_API_INBOUND"
    );
    const teakApi = coreWorkerConfigs(slotPorts(3), {
      backend: "teak-api",
    }).worker;
    expect(teakApi.vars).toMatchObject({ INBOUND_BACKEND: "teak-api" });
    expect(teakApi.services).toContainEqual({
      binding: "TEAK_API_INBOUND",
      entrypoint: "InboundEmail",
      service: "teak-api-e2e",
    });
  });

  test("routes by account through teak-api's routing table on a routed stack", () => {
    const routed = coreWorkerConfigs(slotPorts(3), {
      backend: "routed",
    }).worker;
    expect(routed.vars).not.toHaveProperty("INBOUND_BACKEND");
    expect(routed.services).toContainEqual({
      binding: "TEAK_API_EDGE",
      entrypoint: "EdgeRouter",
      service: "teak-api-e2e",
    });
    expect(routed.services).toContainEqual({
      binding: "TEAK_API_INBOUND",
      entrypoint: "InboundEmail",
      service: "teak-api-e2e",
    });
    const teakApi = coreWorkerConfigs(slotPorts(3), {
      backend: "teak-api",
    }).worker;
    expect(teakApi.services.map((service) => service.binding)).not.toContain(
      "TEAK_API_EDGE"
    );
  });

  test("binds the link fetcher to the fake worker's stand-in", () => {
    const { fakeAi, worker } = coreWorkerConfigs(slotPorts(3));
    expect(worker.durable_objects.bindings).toContainEqual({
      name: "LINK_FETCHER",
      class_name: "FakeLinkFetcher",
      script_name: fakeAi.name,
    });
    expect(fakeAi.migrations).toEqual([
      { tag: "e2e-v1", new_sqlite_classes: ["FakeLinkFetcher"] },
    ]);
  });
});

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
  TEAK_API:
    "Shadow reads compare production's Convex with teak-api; locally, scripts/dev/compare-reads.ts runs the same comparison",
};

describe("coreWorkerConfigs matches the deployed Worker", () => {
  // The routed stack's, which runs teak-api as production does.
  const { worker } = coreWorkerConfigs(slotPorts(3), { backend: "routed" });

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
    expect(names.every((name) => name.startsWith("teak-e2e-"))).toBe(true);
    // Every consumer's dead-letter queue is one the Worker also consumes.
    const consumed = new Set(worker.queues.consumers.map((c) => c.queue));
    for (const consumer of worker.queues.consumers) {
      if (consumer.dead_letter_queue) {
        expect(consumed.has(consumer.dead_letter_queue)).toBe(true);
      }
    }
  });
});
