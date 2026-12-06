import { describe, expect, test } from "bun:test";
import {
  cardProcessingInstanceId,
  exportInstanceId,
  importInstanceId,
  isWorkflowInstanceId,
} from "./workflows";

const CARD_ID = "jd7f2kz9m8w6y1v3h4n5q0r8s2t6u4x1";

describe("instance IDs", () => {
  test("every derived ID is one Cloudflare accepts", () => {
    for (const id of [
      cardProcessingInstanceId(CARD_ID, 12),
      exportInstanceId(CARD_ID),
      importInstanceId(CARD_ID),
    ]) {
      expect(isWorkflowInstanceId(id)).toBe(true);
    }
  });

  test.each([
    ["a colon", "card:abc:1"],
    ["a leading dash", "-card"],
    ["more than 100 characters", "a".repeat(101)],
  ])("rejects an ID with %s", (_label, id) => {
    expect(isWorkflowInstanceId(id)).toBe(false);
  });
});
