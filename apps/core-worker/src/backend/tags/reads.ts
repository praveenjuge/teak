import { Schema } from "effect";
import { type AppReads, appRead } from "../reads/appApi";
import {
  getLatestTagOperation,
  getTagOperation,
  listTagSummary,
} from "./queries";

// The app API's tag reads: tags and tag operations. Each answers null when
// no one is signed in.

export const TAG_READS: AppReads = {
  "tags:listTagSummary": appRead(Schema.Struct({}), (ctx) =>
    ctx.teakUserId ? listTagSummary(ctx) : null
  ),

  "tags:getTagOperation": appRead(
    Schema.Struct({ operationId: Schema.String }),
    (ctx, { operationId }) =>
      ctx.teakUserId ? getTagOperation(ctx, operationId) : null
  ),

  "tags:getLatestTagOperation": appRead(Schema.Struct({}), (ctx) =>
    ctx.teakUserId ? getLatestTagOperation(ctx) : null
  ),
};
