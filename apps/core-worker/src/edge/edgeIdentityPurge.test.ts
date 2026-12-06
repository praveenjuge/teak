import { describe, expect, test } from "bun:test";
import type { FilesOpsEnv } from "../ops";
import { runOp } from "../test/opsHarness";
import { FakeBucket } from "../test/testsupport";

const TOKEN_KEY = `key:${"a".repeat(64)}`;
const WORKOS_KEY = "workos:user_01ABC";

class RecordingKv {
  readonly deleted: string[] = [];
  delete(key: string) {
    this.deleted.push(key);
    return Promise.resolve();
  }
}

const purge = (env: Partial<FilesOpsEnv>, keys: unknown) =>
  runOp(
    { BUCKET: new FakeBucket() as unknown as R2Bucket, ...env },
    "purge-edge-identity",
    { keys }
  );

describe("purge-edge-identity", () => {
  test("forgets each named edge identity entry", async () => {
    const kv = new RecordingKv();
    const answer = await purge(
      { EDGE_IDENTITY: kv as unknown as KVNamespace },
      [TOKEN_KEY, WORKOS_KEY]
    );

    expect(answer.body).toMatchObject({ ok: true, data: { purged: 2 } });
    expect(kv.deleted).toEqual([TOKEN_KEY, WORKOS_KEY]);
  });

  test.each([
    ["a key that isn't an edge identity entry", ["link-page:https://x"]],
    ["too many keys", Array.from({ length: 101 }, () => TOKEN_KEY)],
  ])("refuses %s and deletes nothing", async (_label, keys) => {
    const kv = new RecordingKv();
    const answer = await purge(
      { EDGE_IDENTITY: kv as unknown as KVNamespace },
      keys
    );

    expect(answer.outcome).toBe("INVALID_INPUT");
    expect(kv.deleted).toEqual([]);
  });
});
