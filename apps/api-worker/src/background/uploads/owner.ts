import {
  type AccountContext,
  requireOwner,
} from "../../writes/account/context";
import type { V1WriteCall } from "../../writes/v1/cards";
import { type BackgroundContext, backgroundContext } from "../context";

// The background context an upload's app action or `/v1` write runs with:
// the signed-in owner's (or the API caller's) vault, D1 and Core Worker, as
// a Convex action reaches them through `runMutation` and its ops.

/** The signed-in owner's background work; refuses a signed-out call. */
export const ownerBackground = (ctx: AccountContext): BackgroundContext => {
  requireOwner(ctx);
  if (!ctx.background) {
    throw new Error("background_not_available");
  }
  return ctx.background;
};

/** A `/v1` caller's background work. */
export const v1Background = (call: V1WriteCall): BackgroundContext =>
  backgroundContext(call.stores, call.prepare.env, call.prepare.teakUserId);
