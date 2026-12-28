import { Effect } from "effect";
import { v1Json } from "../reads/v1/envelope";
import { ok, pageAnswer, pageOf } from "../reads/v1/shape";
import {
  accountOf,
  inVault,
  noContent,
  type V1Writes,
} from "../writes/v1/call";
import {
  createUserApiKey,
  revokeAllUserApiKeys,
  revokeUserApiKey,
  rotateUserApiKey,
} from "./apiKeys";
import { createCheckoutLink, createCustomerPortal } from "./billing";
import { deleteMyAccount } from "./deletion";
import { disableEmailSaving, enableEmailSaving } from "./inbound";
import { setLocale } from "./settings";
import { emailSavingAnswer } from "./v1Reads";
import {
  disconnectConnection,
  listAuthkitSessions,
  revokeAuthkitSession,
  revokeOtherAuthkitSessions,
} from "./workos";

// The account's `/v1` writes. Every one is `access: "session"`: a Teak app's
// signed-in person, never an API key or connected app.

const keyAnswer = (status: number, created: { source?: unknown }) => {
  const { source: _source, ...key } = created;
  return { ...ok(key), status };
};

export const ACCOUNT_V1_WRITES: V1Writes = {
  updateMe: (call) =>
    Effect.map(
      inVault(call, (ctx) => setLocale(ctx, call.body)),
      ok
    ),
  deleteMe: (call) => Effect.map(deleteMyAccount(accountOf(call)), noContent),
  createApiKey: (call) =>
    Effect.map(createUserApiKey(accountOf(call), call.body), (key) =>
      keyAnswer(201, key)
    ),
  revokeAllApiKeys: (call) =>
    Effect.map(revokeAllUserApiKeys(accountOf(call)), ok),
  rotateApiKey: (call) =>
    Effect.map(rotateUserApiKey(accountOf(call), call.params), (key) =>
      keyAnswer(200, key)
    ),
  revokeApiKey: (call) =>
    Effect.map(revokeUserApiKey(accountOf(call), call.params), noContent),
  listSessions: (call) =>
    Effect.map(
      listAuthkitSessions(accountOf(call), pageOf(call.query, 10)),
      pageAnswer
    ),
  revokeOtherSessions: (call) =>
    Effect.map(revokeOtherAuthkitSessions(accountOf(call)), ok),
  revokeSession: (call) =>
    Effect.map(revokeAuthkitSession(accountOf(call), call.params), noContent),
  disconnectConnection: (call) =>
    Effect.map(disconnectConnection(accountOf(call), call.params), noContent),
  createCheckout: (call) =>
    Effect.map(createCheckoutLink(accountOf(call), call.body), (url) =>
      v1Json(200, { url })
    ),
  createBillingPortal: (call) =>
    Effect.map(createCustomerPortal(accountOf(call)), (url) =>
      v1Json(200, { url })
    ),
  setEmailSaving: Effect.fn("v1.setEmailSaving")(function* (call) {
    const account = accountOf(call);
    yield* call.body.enabled
      ? enableEmailSaving(account)
      : disableEmailSaving(account);
    return yield* emailSavingAnswer(call.read);
  }),
};
