import { describe, expect, test } from "bun:test";
import { queueRole } from ".";

describe("queueRole", () => {
  test("names the same role on every deployment", () => {
    for (const queue of [
      "teak-api-sweeps",
      "teak-api-sweeps-dev",
      "teak-e2e-api-sweeps",
      "teak-local-api-sweeps",
    ]) {
      expect(queueRole(queue), queue).toBe("api-sweeps");
    }
  });
});
