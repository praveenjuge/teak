import { cardAppUrl } from "@teak/shared/webRoutes";
import {
  type BackgroundContext,
  backgroundContext,
} from "../background/context";
import { type AppUrlEnv, appBaseUrl } from "../reads/appUrl";
import type { V1WriteScope } from "../writes/v1/call";

// The background context an upload's `/v1` write runs with: its caller's
// vault, D1 and Core Worker.

export const v1Background = (call: V1WriteScope): BackgroundContext =>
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
