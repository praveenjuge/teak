import type { PublicApiOperationId } from "@teak/api/contract";
import {
  CheckoutRequest,
  CreateApiKeyRequest,
  SetEmailSavingRequest,
  UpdateMeRequest,
} from "@teak/api/schemas/account";
import { Effect } from "effect";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import {
  appBackedRead,
  decodeInput,
  pageAnswer,
  pageArgs,
} from "../reads/v1/appBacked";
import { v1Json } from "../reads/v1/envelope";
import {
  appBackedAccountWrite,
  appBackedWrite,
  noContent,
} from "../writes/v1/appBacked";
import {
  createUserApiKey,
  revokeAllUserApiKeys,
  revokeUserApiKey,
  rotateUserApiKey,
} from "./apiKeys";
import { createCheckoutLink, createCustomerPortal } from "./billing";
import { deleteMyAccount } from "./deletion";
import { disableEmailSaving, enableEmailSaving } from "./inbound";
import { getEmailSaving } from "./reads";
import { setLocale } from "./settings";
import {
  disconnectConnection,
  listAuthkitSessions,
  revokeAuthkitSession,
  revokeOtherAuthkitSessions,
} from "./workos";

// The account's `/v1` writes, each run by its app function's handler
// (src/backend/writes/v1/appBacked.ts). Every one is `access: "session"`: a Teak
// app's signed-in person, never an API key or connected app.

const withoutSource = (key: unknown) => {
  const { source: _source, ...rest } = key as Record<string, unknown>;
  return rest;
};

const param = (call: V1WriteCall, name: string) => call.params[name] ?? "";

export const ACCOUNT_V1_WRITES: Partial<Record<PublicApiOperationId, V1Write>> =
  {
    updateMe: appBackedWrite(setLocale, {
      input: (call) => decodeInput(UpdateMeRequest, call.body),
    }),
    deleteMe: appBackedAccountWrite(deleteMyAccount, {
      output: noContent,
    }),
    createApiKey: appBackedAccountWrite(createUserApiKey, {
      input: (call) => decodeInput(CreateApiKeyRequest, call.body),
      output: (key) => v1Json(201, withoutSource(key)),
    }),
    revokeAllApiKeys: appBackedAccountWrite(revokeAllUserApiKeys),
    rotateApiKey: appBackedAccountWrite(rotateUserApiKey, {
      input: (call) => ({ keyId: param(call, "keyId") }),
      output: (key) => v1Json(200, withoutSource(key)),
    }),
    revokeApiKey: appBackedAccountWrite(revokeUserApiKey, {
      input: (call) => ({ keyId: param(call, "keyId") }),
      output: noContent,
    }),
    listSessions: appBackedAccountWrite(listAuthkitSessions, {
      input: (call) => pageArgs("listSessions", call.query, 10),
      output: pageAnswer,
    }),
    revokeOtherSessions: appBackedAccountWrite(revokeOtherAuthkitSessions),
    revokeSession: appBackedAccountWrite(revokeAuthkitSession, {
      input: (call) => ({ sessionId: param(call, "sessionId") }),
      output: noContent,
    }),
    disconnectConnection: appBackedAccountWrite(disconnectConnection, {
      input: (call) => ({ consentId: param(call, "consentId") }),
      output: noContent,
    }),
    createCheckout: appBackedAccountWrite(createCheckoutLink, {
      input: (call) => decodeInput(CheckoutRequest, call.body),
      output: (url) => v1Json(200, { url }),
    }),
    createBillingPortal: appBackedAccountWrite(createCustomerPortal, {
      output: (url) => v1Json(200, { url }),
    }),
    setEmailSaving: Effect.fn("v1.setEmailSaving")(function* (call) {
      const { enabled } = yield* decodeInput(SetEmailSavingRequest, call.body);
      yield* appBackedAccountWrite(
        enabled ? enableEmailSaving : disableEmailSaving
      )(call);
      return yield* appBackedRead(getEmailSaving)(call.read, call);
    }),
  };
