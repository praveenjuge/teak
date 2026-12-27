import { Effect } from "effect";
import { type V1Reads, v1Json } from "../reads/v1/envelope";
import { isJobProcessing } from "../reads/v1/isProcessing";
import {
  getLatestTagOperation,
  getTagOperation,
  listTagSummary,
  listTags,
  type TagOperationSummary,
} from "./queries";

// `/v1` tags and tag operations, as the handlers in `publicApi/http/tags.ts`
// answer them, with the public API's serializers
// (`publicApi/http/serializers.ts`).

export const serializeTagOperation = (operation: TagOperationSummary) => ({
  id: operation._id,
  kind: operation.kind,
  from: operation.from,
  to: operation.to ?? null,
  status: operation.status,
  isProcessing: isJobProcessing(operation.status),
  total: operation.total,
  processed: operation.processed,
  changed: operation.changed,
  error: operation.error ?? null,
  createdAt: operation.createdAt,
  updatedAt: operation.updatedAt,
  completedAt: operation.completedAt ?? null,
});

export const TAG_V1_READS: V1Reads = {
  listTags: Effect.fnUntraced(function* (ctx) {
    return v1Json(200, yield* listTags(ctx));
  }),

  getTagSummary: Effect.fnUntraced(function* (ctx) {
    return v1Json(200, {
      summary: ctx.teakUserId ? yield* listTagSummary(ctx) : null,
    });
  }),

  getLatestTagOperation: Effect.fnUntraced(function* (ctx) {
    const operation = ctx.teakUserId ? yield* getLatestTagOperation(ctx) : null;
    return v1Json(200, {
      operation: operation ? serializeTagOperation(operation) : null,
    });
  }),

  getTagOperation: Effect.fnUntraced(function* (ctx, call) {
    const operation = yield* getTagOperation(
      ctx,
      call.params.operationId ?? ""
    );
    return operation
      ? v1Json(200, serializeTagOperation(operation))
      : v1Json(404, { code: "NOT_FOUND", error: "Tag operation not found" });
  }),
};
