import { parsePublicApiBody } from "@teak/shared/publicApiBodies";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import type { TagOperationKind } from "@teak/shared/tags";
import type { V1Write } from "../../cards/v1/writes";
import { serializeTagOperation } from "../../reads/library/v1";
import { V1Error } from "../../reads/v1/envelope";
import { runWrite } from "../run";
import { requestTagSummary, startTagOperation } from "./tagOperations";

// The `/v1` tags writes in the backend (`publicApi/http/tags.ts`): each starts
// a tag operation and answers 202 with it.

/** `tagChangeOf`: the tag a change starts from and the one it ends at. */
const tagChangeOf = (
  kind: TagOperationKind,
  body: unknown
): { error: string } | { from: string; to?: string } => {
  switch (kind) {
    case "rename": {
      const parsed = parsePublicApiBody("renameTag", body);
      return "error" in parsed ? parsed : parsed.body;
    }
    case "merge": {
      const parsed = parsePublicApiBody("mergeTags", body);
      return "error" in parsed
        ? parsed
        : { from: parsed.body.from, to: parsed.body.into };
    }
    case "delete": {
      const parsed = parsePublicApiBody("deleteTag", body);
      return "error" in parsed ? parsed : { from: parsed.body.tag };
    }
    default:
      return kind satisfies never;
  }
};

const startOperation =
  (kind: TagOperationKind): V1Write =>
  async (call) => {
    const change = tagChangeOf(kind, call.body);
    if ("error" in change) {
      throw new V1Error(400, "INVALID_INPUT", change.error);
    }
    const operation = await runWrite(call.stores, call.prepare, (ctx) =>
      startTagOperation(ctx, { kind, ...change })
    );
    const serialized = serializeTagOperation(operation);
    return { status: 202, body: { operationId: serialized.id, ...serialized } };
  };

// The `/v1` tags writes in the backend.
export const TAG_V1_WRITES: Partial<Record<PublicApiOperationId, V1Write>> = {
  renameTag: startOperation("rename"),
  mergeTags: startOperation("merge"),
  deleteTag: startOperation("delete"),
  // A Teak app's session only.
  requestTagSummary: async (call) => {
    await runWrite(call.stores, call.prepare, (ctx) => requestTagSummary(ctx));
    return { status: 204, body: null };
  },
};

/**
 * Each operation's message for an unexpected failure (its JSON 500). The
 * tag operations have none of their own: "The request failed".
 */
export const TAG_V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = {};
