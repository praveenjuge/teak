import { type V1Reads, v1Json } from "../reads/v1/envelope";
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
  total: operation.total,
  processed: operation.processed,
  changed: operation.changed,
  error: operation.error ?? null,
  createdAt: operation.createdAt,
  updatedAt: operation.updatedAt,
  completedAt: operation.completedAt ?? null,
});

export const TAG_V1_READS: V1Reads = {
  listTags: (ctx) => v1Json(200, listTags(ctx)),

  // A Teak app's session only, with each tag's casing for the tag screen.
  getTagSummary: (ctx) =>
    v1Json(200, { summary: ctx.teakUserId ? listTagSummary(ctx) : null }),

  getLatestTagOperation: (ctx) => {
    const operation = ctx.teakUserId ? getLatestTagOperation(ctx) : null;
    return v1Json(200, {
      operation: operation ? serializeTagOperation(operation) : null,
    });
  },

  getTagOperation: (ctx, call) => {
    const operation = getTagOperation(ctx, call.params.operationId ?? "");
    return operation
      ? v1Json(200, serializeTagOperation(operation))
      : v1Json(404, { code: "NOT_FOUND", error: "Tag operation not found" });
  },
};
