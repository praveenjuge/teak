import { describe, expect, test } from "bun:test";
import type { Env } from "./env";
import worker, { ShadowReads } from "./index";
import type { ReadCall } from "./reads/serve";
import { serveRead } from "./reads/serve";
import { doc, scenario, TEAK_USER } from "./test/vaultScenario";

// The Worker's own exports: the `ShadowReads` entrypoint the edge calls over
// its service binding, and the cron.

const shadowEnv = async () => {
  const world = await scenario();
  await world.put("cards", [
    doc("cards", {
      userId: TEAK_USER,
      content: "Shadowed note",
      type: "text",
      savedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
    }),
  ]);
  await world.d1
    .prepare(
      "INSERT INTO shadow_accounts (teak_user_id, copy_started_at, copy_finished_at, copy_ok) VALUES (?, 1, 2, 1)"
    )
    .bind(TEAK_USER)
    .run();
  const env = {
    ...world.env,
    GLOBAL_DB: world.d1,
    USER_VAULT: {
      getByName: () => ({
        serveRead: (call: ReadCall) => serveRead(world.stores, world.env, call),
      }),
    },
  } as unknown as Env;
  return { env, world };
};

const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
};

describe("the ShadowReads entrypoint", () => {
  test("runs a read as the account it names and records how it compares", async () => {
    const { env, world } = await shadowEnv();
    const entrypoint = new ShadowReads(ctx as never, env);
    await entrypoint.shadowRead({
      at: 10,
      authorization: null,
      body: null,
      convex: { status: 200, body: JSON.stringify({ items: [] }) },
      method: "GET",
      path: "/v1/folders",
      search: "",
      teakUserId: TEAK_USER,
    });
    const recorded = await world.d1
      .prepare("SELECT teak_user_id, route, outcome FROM shadow_reads")
      .all();
    expect(recorded.results).toEqual([
      { teak_user_id: TEAK_USER, route: "listFolders", outcome: "match" },
    ]);
  });

  test("notes a write of the account", async () => {
    const { env, world } = await shadowEnv();
    await new ShadowReads(ctx as never, env).noteWrite({
      at: 5000,
      teakUserId: TEAK_USER,
    });
    expect(
      await world.d1
        .prepare("SELECT last_write_at FROM shadow_accounts")
        .first()
    ).toEqual({ last_write_at: 5000 });
  });
});

test("the cron refreshes shadowed accounts' copies", async () => {
  const { env } = await shadowEnv();
  const pending: Promise<unknown>[] = [];
  worker.scheduled(
    {} as ScheduledController,
    // No Convex deployment to copy from: the refresh finds nothing to do.
    env,
    {
      ...ctx,
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    } as never
  );
  // The shadow copies' refresh, and the background crons (which do nothing
  // where teak-api takes no writes).
  expect(pending).toHaveLength(2);
  expect(await pending[0]).toEqual([]);
  expect(await pending[1]).toBeUndefined();
});
