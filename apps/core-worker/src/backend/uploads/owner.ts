import { cardAppUrl } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import { type AccountContext, owner } from "../account/context";
import {
  type BackgroundContext,
  backgroundContext,
} from "../background/context";
import type { V1WriteCall } from "../cards/v1/writes";
import type { ReadError } from "../reads/appApi";
import { type AppUrlEnv, appBaseUrl } from "../reads/appUrl";

// The background context an upload's app action or `/v1` write runs with:
// the signed-in owner's (or the API caller's) vault, D1 and Core Worker.

/** The signed-in owner's background work; refuses a signed-out call. */
export const ownerBackground = Effect.fnUntraced(function* (
  ctx: AccountContext
): Effect.fn.Return<BackgroundContext, ReadError> {
  yield* owner(ctx);
  if (!ctx.background) {
    return yield* Effect.die(new Error("background_not_available"));
  }
  return ctx.background;
});

export const v1Background = (call: V1WriteCall): BackgroundContext =>
  backgroundContext(call.stores, call.prepare.env, call.prepare.teakUserId);

/** How an upload's answer names the card made from it, once there is one. */
export const madeCardFields = (
  env: AppUrlEnv,
  requestUrl: string,
  cardId: string | undefined
) =>
  cardId === undefined
    ? {}
    : { appUrl: cardAppUrl(appBaseUrl(env, requestUrl), cardId), cardId };
