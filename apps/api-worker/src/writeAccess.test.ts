import { describe, expect, test } from "bun:test";
import {
  servesAllWrites,
  servesAnyWrites,
  servesWritesFor,
  writeAccounts,
} from "./writeAccess";

// Whom teak-api takes writes for: everyone, the listed accounts, or no one.

describe("write access", () => {
  test("the all-accounts switch covers every account", () => {
    const env = { TEAK_API_SERVES_WRITES: "true" };
    expect(servesAllWrites(env)).toBe(true);
    expect(servesWritesFor(env, "teak_anyone")).toBe(true);
    expect(servesWritesFor(env, null)).toBe(true);
  });

  test("a list covers its accounts alone, and no one signed out", () => {
    const env = { TEAK_API_WRITE_ACCOUNTS: " teak_a, ,teak_b " };
    expect([...writeAccounts(env)]).toEqual(["teak_a", "teak_b"]);
    expect(servesAllWrites(env)).toBe(false);
    expect(servesAnyWrites(env)).toBe(true);
    expect(servesWritesFor(env, "teak_b")).toBe(true);
    expect(servesWritesFor(env, "teak_c")).toBe(false);
    expect(servesWritesFor(env, null)).toBe(false);
  });

  test("nothing set is dark", () => {
    expect(servesAnyWrites({})).toBe(false);
    expect(servesWritesFor({ TEAK_API_SERVES_WRITES: "1" }, "teak_a")).toBe(
      false
    );
  });
});
