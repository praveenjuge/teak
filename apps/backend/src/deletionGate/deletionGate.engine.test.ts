import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createTestHarness } from "wrangler";
import type GateTest from "./deletionGate.integration-entry";
import type { GateAction } from "./deletionGate.integration-entry";

// The deletion gate on Cloudflare's real runtime (Miniflare, through
// Wrangler's test harness): what only it decides is whether bytes, their
// length and R2's answers cross RPC to a Durable Object and back.

const MIB = 1024 * 1024;

const server = createTestHarness({
  root: join(import.meta.dir, "../.."),
  workers: [
    {
      config: {
        name: "teak-gate-engine-test",
        main: "src/deletionGate/deletionGate.integration-entry.ts",
        compatibility_date: "2026-08-01",
        compatibility_flags: ["nodejs_compat"],
        r2_buckets: [{ binding: "BUCKET", bucket_name: "gate-test" }],
        durable_objects: {
          bindings: [
            { name: "OBJECT_GATES", class_name: "ObjectDeletionGate" },
          ],
        },
        migrations: [{ tag: "v1", new_sqlite_classes: ["ObjectDeletionGate"] }],
      },
    },
  ],
});

const run = async (action: GateAction, key: string): Promise<unknown> => {
  const gate = await server
    .getWorker<object, { default: typeof GateTest }>()
    .getExport();
  return await gate.run(action, key);
};

beforeAll(async () => {
  await server.listen();
}, 120_000);

afterAll(async () => {
  await server.close();
});

describe("the deletion gate over RPC", () => {
  test("stores an upload's stream with its type and answers R2's object", async () => {
    expect(await run("putStream", "a")).toEqual({
      contentType: "image/png",
      customMetadata: { source: "test" },
      key: "a",
      md5: expect.stringMatching(/^[0-9a-f]{32}$/u),
      size: 40 * MIB,
      uploaded: true,
    });
    expect(await run("head", "a")).toMatchObject({
      contentType: "image/png",
      size: 40 * MIB,
    });
  }, 60_000);

  test("stores more bytes than one RPC value holds, and a blob", async () => {
    expect(await run("putBytes", "big")).toMatchObject({ size: 40 * MIB });
    expect(await run("putBlob", "blob")).toMatchObject({ size: 4 });
  }, 60_000);

  test("answers null when a conditional put doesn't hold", async () => {
    await run("putText", "conditional");
    expect(await run("putIfOther", "conditional")).toBeNull();
  }, 60_000);

  test("uploads parts side by side and completes them", async () => {
    expect(await run("multipart", "video")).toMatchObject({
      contentType: "video/mp4",
      key: "video",
      size: 6 * MIB + 3,
    });
  }, 60_000);

  test("refuses every write once the key is frozen, and keeps the file", async () => {
    await run("putText", "frozen");
    expect(await run("isFrozen", "frozen")).toBe(false);
    expect(await run("freeze", "frozen")).toBe(true);
    expect(await run("isFrozen", "frozen")).toBe(true);
    for (const write of ["putStream", "putBytes", "multipart"] as const) {
      expect(await run(write, "frozen")).toBe(
        "error: Object writes are blocked."
      );
    }
    expect(await run("head", "frozen")).toMatchObject({ size: 4 });
    // Another key's gate is its own.
    expect(await run("putText", "other")).toMatchObject({ size: 4 });
  }, 60_000);

  test("aborting an upload that is already gone succeeds", async () => {
    expect(await run("abortTwice", "gone")).toBe("aborted");
  }, 60_000);
});
