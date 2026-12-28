import { Database } from "bun:sqlite";
import { LIVE_SESSION_HEADER } from "@teak/api/live";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { testVault, wakeVault } from "../test/storage";
import { handedSession, isSignedOut, noteSignOut } from "./liveSessions";

const NOW = 1_800_000_000_000;

const vault = Effect.gen(function* () {
  const db = new Database(":memory:");
  yield* wakeVault(db);
  yield* TestClock.setTime(NOW);
  return testVault(db);
});

describe("live sockets of signed-out sessions", () => {
  it.effect("an older token of a signed-out device opens no socket", () =>
    Effect.gen(function* () {
      const db = yield* vault;
      const old = NOW - 60_000;
      yield* noteSignOut(db, { id: "laptop", others: false });
      const refused = (id: string, issuedAt: number) =>
        isSignedOut(db, { id, issuedAt });
      expect(yield* refused("laptop", old)).toBe(true);
      expect(yield* refused("phone", old)).toBe(false);

      yield* noteSignOut(db, { id: "phone", others: true });
      expect(yield* refused("phone", old)).toBe(false);
      expect(yield* refused("tablet", old)).toBe(true);
      // Someone who signs in after that is not one of the others.
      expect(yield* refused("tablet", NOW)).toBe(false);
    })
  );

  it("reads the session the Worker handed over, and nothing else", () => {
    const session = { id: "s", issuedAt: 1000 };
    const headers = (value: string) =>
      new Headers({ [LIVE_SESSION_HEADER]: value });
    expect(handedSession(headers(JSON.stringify(session)))).toEqual(session);
    expect(handedSession(headers("nonsense"))).toBeNull();
    expect(handedSession(new Headers())).toBeNull();
  });
});
