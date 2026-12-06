import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cronProfile,
  cronTasksOn,
  scheduleFor,
} from "@teak/shared/cronSchedules";
import {
  PUBLIC_API_OPERATION_IDS,
  publicApiEndpointLabel,
} from "@teak/shared/publicApiContract";

// Checks that the backend's own definitions match files in other workspaces:
// the Core Worker's Wrangler configs and the API docs page. They live here,
// with the other repository checks, because these tests read the whole tree.

const ROOT = join(import.meta.dir, "../..");

/** What `GET /v1` lists: every operation except the two outside `/v1/`. */
const V1_ENDPOINTS = PUBLIC_API_OPERATION_IDS.filter(
  (id) => id !== "getHealth" && id !== "getApiDiscovery"
).map(publicApiEndpointLabel);
const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

describe("Core Worker Cron Triggers", () => {
  const config = (file: string) =>
    Bun.JSONC.parse(read(file)) as {
      triggers?: { crons?: string[] };
      vars?: { CRON_PROFILE?: string };
    };

  test.each([
    "apps/core-worker/wrangler.jsonc",
    "apps/core-worker/development/wrangler.jsonc",
    "apps/core-worker/self-host/wrangler.jsonc",
  ])(
    "the Cloudflare tasks' schedules for its profile are exactly the Cron Triggers in %s",
    (file) => {
      const { triggers, vars } = config(file);
      const profile = cronProfile(vars?.CRON_PROFILE);
      const schedules = new Set(
        cronTasksOn("cloudflare").map((task) => scheduleFor(task, profile))
      );
      expect([...new Set(triggers?.crons ?? [])].sort()).toEqual(
        [...schedules].sort()
      );
    }
  );

  test("only the development Worker runs the development profile", () => {
    expect(
      [
        "apps/core-worker/wrangler.jsonc",
        "apps/core-worker/development/wrangler.jsonc",
        "apps/core-worker/self-host/wrangler.jsonc",
      ].map((file) => cronProfile(config(file).vars?.CRON_PROFILE))
    ).toEqual(["production", "development", "production"]);
  });
});

test("teak-api has the Cron Trigger that runs its background crons", () => {
  // Its scheduled handler (apps/api-worker/src/background/sweeps.ts) runs on
  // every trigger; without one, no sweep or backup ever runs.
  const { triggers } = Bun.JSONC.parse(
    read("apps/api-worker/wrangler.jsonc")
  ) as { triggers?: { crons?: string[] } };
  expect(triggers?.crons ?? []).not.toEqual([]);
});

test("the API page documents every /v1 method and path", () => {
  const docs = read("apps/docs/content/docs/(developers)/api.mdx");
  const tableRow = (path: string) =>
    docs.split("\n").find((line) => line.startsWith(`| \`${path}\` |`)) ?? "";
  const undocumented = V1_ENDPOINTS.filter((endpoint) => {
    const [method = "", path = ""] = endpoint.split(" ");
    return !(docs.includes(endpoint) || tableRow(path).includes(method));
  });
  expect(docs).toContain("/openapi.json");
  expect(undocumented).toEqual([]);
});
