import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKEND_TICK, CRONS } from "@teak/shared/cronSchedules";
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
    };

  // Every cron runs from the backend tick; development runs no backend, so
  // it has only the weekly sweep of pending uploads.
  test.each([
    ["apps/core-worker/wrangler.jsonc", true],
    ["apps/core-worker/development/wrangler.jsonc", false],
    ["apps/core-worker/self-host/wrangler.jsonc", true],
  ])("the Cron Triggers in %s fit its backend", (file, backend) => {
    expect(config(file).triggers?.crons ?? []).toEqual(
      backend ? [BACKEND_TICK] : [CRONS.sweepStalePendingUploads.schedule]
    );
  });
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
