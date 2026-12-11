import { describe, expect, test } from "bun:test";
import { retriesLater, syncCallerOf } from "./vaultSync";

describe("vault sync", () => {
  test("reads only a caller the Worker could have written", () => {
    expect(
      syncCallerOf(JSON.stringify({ cardSource: "web", teakUserId: "u1" }))
    ).toEqual({ cardSource: "web", teakUserId: "u1" });
    expect(syncCallerOf(null)).toBeNull();
    expect(syncCallerOf("not json")).toBeNull();
    expect(syncCallerOf(JSON.stringify({ teakUserId: "u1" }))).toBeNull();
  });

  test("a failed or rate-limited write is sent again; a refusal is the entry's outcome", () => {
    expect(retriesLater(500)).toBe(true);
    expect(retriesLater(503)).toBe(true);
    expect(retriesLater(429)).toBe(true);
    expect(retriesLater(404)).toBe(false);
    expect(retriesLater(200)).toBe(false);
  });
});
