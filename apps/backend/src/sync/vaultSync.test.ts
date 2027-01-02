import { describe, expect, test } from "bun:test";
import { retriesLater, syncCallerOf } from "./vaultSync";

describe("vault sync", () => {
  test("reads only a caller the Worker could have written", () => {
    expect(
      syncCallerOf(JSON.stringify({ cardSource: "web", teakUserId: "u1" }))
    ).toEqual({ cardSource: "web", teakUserId: "u1" });
    const signedIn = {
      cardSource: "web",
      session: { id: "s", issuedAt: 1000 },
      teakUserId: "u1",
    } as const;
    expect(syncCallerOf(JSON.stringify(signedIn))).toEqual(signedIn);
    expect(syncCallerOf(null)).toBeNull();
    expect(syncCallerOf("not json")).toBeNull();
    expect(syncCallerOf(JSON.stringify({ teakUserId: "u1" }))).toBeNull();
  });

  test("a failed or rate-limited write is sent again; a refusal is the entry's outcome", () => {
    const later = (status: number, code = "ANY") =>
      retriesLater({ body: JSON.stringify({ code, error: "" }), status });
    expect(later(500)).toBe(true);
    expect(later(503)).toBe(true);
    expect(later(429)).toBe(true);
    expect(later(409, "IN_PROGRESS")).toBe(true);
    expect(later(409, "CONFLICT")).toBe(false);
    expect(later(404)).toBe(false);
    expect(later(200)).toBe(false);
    expect(retriesLater({ body: "", status: 409 })).toBe(false);
  });
});
