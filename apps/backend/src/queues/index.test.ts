import { describe, expect, test } from "bun:test";
import { queueRole } from ".";

describe("queueRole", () => {
  test("names the same role on every deployment", () => {
    for (const queue of [
      "teak-r2-events",
      "teak-r2-events-dev",
      "teak-e2e-r2-events",
      "teak-local-r2-events",
    ]) {
      expect(queueRole(queue), queue).toBe("r2-events");
    }
  });
});
