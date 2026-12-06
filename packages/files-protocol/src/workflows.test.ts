import { describe, expect, test } from "bun:test";
import {
  cardProcessingInstanceId,
  exportInstanceId,
  importInstanceId,
  isWorkflowInstanceId,
  parseWorkflowRpcBatchRequest,
  parseWorkflowRpcRequest,
  WORKFLOW_RPC_MAX_BATCH_OPS,
} from "./workflows";

const CARD_ID = "jd7f2kz9m8w6y1v3h4n5q0r8s2t6u4x1";

describe("parseWorkflowRpcRequest", () => {
  test("accepts a query, mutation or action by name", () => {
    expect(
      parseWorkflowRpcRequest({
        args: { cardId: CARD_ID },
        kind: "query",
        name: "ai/queries:getCardForAI",
      })
    ).toEqual({
      args: { cardId: CARD_ID },
      kind: "query",
      name: "ai/queries:getCardForAI",
    });
  });

  test("accepts a guard on a mutation", () => {
    expect(
      parseWorkflowRpcRequest({
        args: {},
        guard: { cardId: CARD_ID, rev: 3 },
        kind: "mutation",
        name: "ai/mutations:updateCardProcessing",
      })?.guard
    ).toEqual({ cardId: CARD_ID, rev: 3 });
  });

  test.each([
    [
      "a guard on a query",
      {
        args: {},
        guard: { cardId: CARD_ID, rev: 1 },
        kind: "query",
        name: "a:b",
      },
    ],
    [
      "a fractional revision",
      {
        args: {},
        guard: { cardId: CARD_ID, rev: 1.5 },
        kind: "mutation",
        name: "a:b",
      },
    ],
    ["an unknown kind", { args: {}, kind: "httpAction", name: "a:b" }],
    ["a name without an export", { args: {}, kind: "query", name: "cards" }],
    ["a name with spaces", { args: {}, kind: "query", name: "a b:c" }],
    ["missing args", { kind: "query", name: "a:b" }],
    ["an array", [{ args: {}, kind: "query", name: "a:b" }]],
  ])("rejects %s", (_label, value) => {
    expect(parseWorkflowRpcRequest(value)).toBeNull();
  });
});

describe("parseWorkflowRpcBatchRequest", () => {
  const op = {
    args: { cardId: CARD_ID },
    kind: "query" as const,
    name: "a/b:c",
  };

  test("accepts queries and mutations in order, with a guard", () => {
    expect(
      parseWorkflowRpcBatchRequest({
        guard: { cardId: CARD_ID, rev: 2 },
        kind: "batch",
        ops: [op, { ...op, kind: "mutation", name: "a/b:d" }],
      })
    ).toEqual({
      guard: { cardId: CARD_ID, rev: 2 },
      kind: "batch",
      ops: [op, { ...op, kind: "mutation", name: "a/b:d" }],
    });
  });

  test("leaves a single call to parseWorkflowRpcRequest", () => {
    expect(parseWorkflowRpcBatchRequest(op)).toBeNull();
  });

  test.each([
    ["no ops", { kind: "batch", ops: [] }],
    [
      "too many ops",
      {
        kind: "batch",
        ops: Array.from({ length: WORKFLOW_RPC_MAX_BATCH_OPS + 1 }, () => op),
      },
    ],
    ["an action", { kind: "batch", ops: [{ ...op, kind: "action" }] }],
    [
      "an op without args",
      { kind: "batch", ops: [{ kind: "query", name: "a:b" }] },
    ],
    ["a bad name", { kind: "batch", ops: [{ ...op, name: "nope" }] }],
    [
      "a negative revision",
      { guard: { cardId: CARD_ID, rev: -1 }, kind: "batch", ops: [op] },
    ],
    ["a guard without a card", { guard: { rev: 1 }, kind: "batch", ops: [op] }],
  ])("rejects %s", (_label, value) => {
    expect(parseWorkflowRpcBatchRequest(value)).toBeNull();
  });
});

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
