import type { PublicApiOperationId } from "@teak/api/contract";
import type { TagOperationKind } from "@teak/shared/cards/tags";
import { Effect } from "effect";
import {
  inVault,
  noContent,
  type V1WriteScope,
  type V1Writes,
} from "../writes/v1/call";
import { requestTagSummary, startTagOperation } from "./tagOperations";
import { serializeTagOperation } from "./v1Reads";

// The `/v1` tags writes in the backend (`publicApi/http/tags.ts`): each starts
// a tag operation and answers 202 with it.

const startOperation = Effect.fn("v1.tagOperation")(function* (
  call: V1WriteScope,
  change: { from: string; kind: TagOperationKind; to?: string }
) {
  const operation = yield* inVault(call, (ctx) =>
    startTagOperation(ctx, change)
  );
  const serialized = serializeTagOperation(operation);
  return { status: 202, body: { operationId: serialized.id, ...serialized } };
});

export const TAG_V1_WRITES: V1Writes = {
  renameTag: (call) => startOperation(call, { kind: "rename", ...call.body }),
  mergeTags: (call) =>
    startOperation(call, {
      from: call.body.from,
      kind: "merge",
      to: call.body.into,
    }),
  deleteTag: (call) =>
    startOperation(call, { from: call.body.tag, kind: "delete" }),
  requestTagSummary: (call) =>
    Effect.map(inVault(call, requestTagSummary), noContent),
};

/**
 * Each operation's message for an unexpected failure (its JSON 500). The
 * tag operations have none of their own: "The request failed".
 */
export const TAG_V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = {};
