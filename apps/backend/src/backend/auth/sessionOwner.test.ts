import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { scenario, TEAK_USER, userDoc } from "../test/vaultScenario";
import { watchedD1 } from "../test/watchedD1";
import {
  OWNER_OUTAGE_TTL_MS,
  OWNER_TTL_MS,
  sessionOwner,
} from "./sessionOwner";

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

let world: Effect.Success<ReturnType<typeof scenario>>;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
    })
  )
);

const owner = (d1: D1Database, at: number, verified = true) =>
  sessionOwner(d1, WORKOS_USER, verified, at);

describe("sessionOwner", () => {
  it.live(
    "reads D1 once, then answers from the isolate until it is stale",
    () =>
      Effect.gen(function* () {
        yield* world.put("users", [userDoc()]);
        const { d1, reads } = counted(world.d1);
        const ok = { status: "ok", teakUserId: TEAK_USER };
        expect(yield* owner(d1, 1000)).toEqual(ok);
        expect(yield* owner(d1, 1000 + OWNER_TTL_MS - 1)).toEqual(ok);
        expect(reads.primary).toBe(1);
        expect(yield* owner(d1, 1000 + OWNER_TTL_MS)).toEqual(ok);
        expect(reads.primary).toBe(2);
      })
  );

  it.live("keeps a known owner signed in for an hour while D1 is down", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      const d1 = watchedD1(world.d1);
      const ok = yield* owner(d1.binding, 1000);
      d1.down = true;
      expect(yield* owner(d1.binding, 1000 + OWNER_TTL_MS)).toEqual(ok);
      expect(
        yield* Effect.flip(owner(d1.binding, 1000 + OWNER_OUTAGE_TTL_MS))
      ).toMatchObject({ _tag: "GlobalDatabaseFailed" });
    })
  );

  it.live("never caches for a session whose email isn't verified", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      const { d1, reads } = counted(world.d1);
      expect(yield* owner(d1, 1000)).toMatchObject({ status: "ok" });
      expect(yield* owner(d1, 1001, false)).toMatchObject({
        reason: "verify_email",
        status: "denied",
      });
      expect(reads.primary).toBe(2);
    })
  );

  it.live("reads a replica, and asks the primary before refusing", () =>
    Effect.gen(function* () {
      const lagging = (yield* scenario()).d1;
      yield* world.put("users", [userDoc()]);
      const { d1, reads } = counted(world.d1, lagging);
      expect(yield* owner(d1, 1000)).toEqual({
        status: "ok",
        teakUserId: TEAK_USER,
      });
      expect(reads).toEqual({ primary: 1, replica: 1 });
    })
  );

  it.live("a replica that has the user saves the primary read", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      const { d1, reads } = counted(world.d1, world.d1);
      expect(yield* owner(d1, 1000)).toMatchObject({ status: "ok" });
      expect(reads).toEqual({ primary: 0, replica: 1 });
    })
  );
});
