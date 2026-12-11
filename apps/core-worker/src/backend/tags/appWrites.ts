import { Schema } from "effect";
import { type AppWrites, appWrite } from "../writes/appWrite";
import { requestTagSummary, startTagOperation } from "./tagOperations";

// The app API's tags mutations in the backend (`tags.ts`).
export const TAG_APP_WRITES: AppWrites = {
  "tags:startTagOperation": appWrite(
    Schema.Struct({
      kind: Schema.Literals(["rename", "merge", "delete"]),
      from: Schema.String,
      to: Schema.optional(Schema.String),
    }),
    (ctx, args) => startTagOperation(ctx, args)
  ),
  // Signed out, answers null instead of refusing.
  "tags:requestTagSummary": appWrite(
    Schema.Struct({}),
    (ctx) => requestTagSummary(ctx),
    { signedOut: null }
  ),
};
