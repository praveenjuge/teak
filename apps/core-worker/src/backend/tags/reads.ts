import { Effect, Schema } from "effect";
import { type AppReads, appRead } from "../reads/appApi";
import {
  getLatestTagOperation,
  getTagOperation,
  listTagSummary,
} from "./queries";

// The app API's tag reads: tags and tag operations. Each answers null when
// no one is signed in.

export const TAG_READS: AppReads = {
  "tags:listTagSummary": appRead(
    Schema.Struct({}),
    Effect.fnUntraced(function* (ctx) {
      return ctx.teakUserId ? yield* listTagSummary(ctx) : null;
    })
  ),

  "tags:getTagOperation": appRead(
    Schema.Struct({ operationId: Schema.String }),
    Effect.fnUntraced(function* (ctx, { operationId }) {
      return ctx.teakUserId ? yield* getTagOperation(ctx, operationId) : null;
    })
  ),

  "tags:getLatestTagOperation": appRead(
    Schema.Struct({}),
    Effect.fnUntraced(function* (ctx) {
      return ctx.teakUserId ? yield* getLatestTagOperation(ctx) : null;
    })
  ),
};
