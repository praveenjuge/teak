import { beforeEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { scenario, TEAK_USER, userDoc } from "../test/vaultScenario";
import { OWNER_TTL_MS, sessionOwner } from "./sessionOwner";

// Which Teak user a session acts as, without a D1 read on every call: the
// isolate cache, and read replicas whose refusals the primary confirms.

const WORKOS_USER = userDoc().workosUserId as string;

/** Counts the statements a D1 binding prepares. */
const counted = (d1: D1Database, replica?: D1Database) => {
  const reads = { primary: 0, replica: 0 };
  const count = (db: D1Database, side: "primary" | "replica") =>
    new Proxy(db, {
      get(target, property) {
        if (property === "prepare") {
          return (query: string) => {
            reads[side] += 1;
            return target.prepare(query);
          };
        }
        if (property === "withSession") {
          return replica ? () => count(replica, "replica") : undefined;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return { d1: count(d1, "primary"), reads };
};

let world: Awaited<ReturnType<typeof scenario>>;

beforeEach(async () => {
  world = await scenario();
});

const owner = (d1: D1Database, at: number, verified = true) =>
  Effect.runPromise(sessionOwner(d1, WORKOS_USER, verified, at));

describe("sessionOwner", () => {
  test("reads D1 once, then answers from the isolate until it is stale", async () => {
    await world.put("users", [userDoc()]);
    const { d1, reads } = counted(world.d1);
    const ok = { status: "ok", teakUserId: TEAK_USER };
    expect(await owner(d1, 1000)).toEqual(ok);
    expect(await owner(d1, 1000 + OWNER_TTL_MS - 1)).toEqual(ok);
    expect(reads.primary).toBe(1);
    expect(await owner(d1, 1000 + OWNER_TTL_MS)).toEqual(ok);
    expect(reads.primary).toBe(2);
  });

  test("never caches for a session whose email isn't verified", async () => {
    await world.put("users", [userDoc()]);
    const { d1, reads } = counted(world.d1);
    expect(await owner(d1, 1000)).toMatchObject({ status: "ok" });
    expect(await owner(d1, 1001, false)).toMatchObject({
      reason: "verify_email",
      status: "denied",
    });
    expect(reads.primary).toBe(2);
  });

  test("reads a replica, and asks the primary before refusing", async () => {
    const lagging = (await scenario()).d1;
    await world.put("users", [userDoc()]);
    const { d1, reads } = counted(world.d1, lagging);
    expect(await owner(d1, 1000)).toEqual({
      status: "ok",
      teakUserId: TEAK_USER,
    });
    expect(reads).toEqual({ primary: 1, replica: 1 });
  });

  test("a replica that has the user saves the primary read", async () => {
    await world.put("users", [userDoc()]);
    const { d1, reads } = counted(world.d1, world.d1);
    expect(await owner(d1, 1000)).toMatchObject({ status: "ok" });
    expect(reads).toEqual({ primary: 0, replica: 1 });
  });
});
