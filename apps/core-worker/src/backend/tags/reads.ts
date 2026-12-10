import { z } from "zod";
import { type AppReads, appRead } from "../reads/appApi";
import {
  getLatestTagOperation,
  getTagOperation,
  listTagSummary,
} from "./queries";

// The app API's tag reads: tags and tag operations. Each answers null when
// no one is signed in.

export const TAG_READS: AppReads = {
  "tags:listTagSummary": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? listTagSummary(ctx) : null
  ),

  "tags:getTagOperation": appRead(
    z.strictObject({ operationId: z.string() }),
    (ctx, { operationId }) =>
      ctx.teakUserId ? getTagOperation(ctx, operationId) : null
  ),

  "tags:getLatestTagOperation": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? getLatestTagOperation(ctx) : null
  ),
};
