import { z } from "zod";
import { type AppWrites, appWrite } from "../appWrite";
import { requestTagSummary, startTagOperation } from "./tagOperations";

// The app API's tags mutations on teak-api (`tags.ts`).
export const TAG_APP_WRITES: AppWrites = {
  "tags:startTagOperation": appWrite(
    z.strictObject({
      kind: z.enum(["rename", "merge", "delete"]),
      from: z.string(),
      to: z.string().optional(),
    }),
    (ctx, args) => startTagOperation(ctx, args)
  ),
  // Signed out, Convex answers null instead of refusing.
  "tags:requestTagSummary": appWrite(
    z.strictObject({}),
    (ctx) => requestTagSummary(ctx),
    { signedOut: null }
  ),
};
