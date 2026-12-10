import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import {
  CheckoutRequest,
  CreateApiKeyRequest,
  SetEmailSavingRequest,
  UpdateMeRequest,
} from "@teak/shared/publicApiSchemas/account";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import {
  appBackedRead,
  pageAnswer,
  pageArgs,
  parseInput,
} from "../reads/v1/appBacked";
import { v1Json } from "../reads/v1/envelope";
import { appBackedWrite, bodyObject, noContent } from "../writes/v1/appBacked";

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
    updateMe: appBackedWrite("settings/preferences:setLocale", {
      input: (call) => parseInput(UpdateMeRequest, call.body),
    }),
    deleteMe: appBackedWrite("accountDeletion:deleteMyAccount", {
      output: noContent,
    }),
    createApiKey: appBackedWrite("apiKeys:createUserApiKey", {
      input: (call) => parseInput(CreateApiKeyRequest, call.body),
      output: (key) => v1Json(201, withoutSource(key)),
    }),
    revokeAllApiKeys: appBackedWrite("apiKeys:revokeAllUserApiKeys"),
    rotateApiKey: appBackedWrite("apiKeys:rotateUserApiKey", {
      input: (call) => ({ keyId: param(call, "keyId") }),
      output: (key) => v1Json(200, withoutSource(key)),
    }),
    revokeApiKey: appBackedWrite("apiKeys:revokeUserApiKey", {
      input: (call) => ({ keyId: param(call, "keyId") }),
      output: noContent,
    }),
    listSessions: appBackedWrite("securitySessions:listAuthkitSessions", {
      input: (call) => pageArgs(call.query, 10),
      output: pageAnswer,
    }),
    revokeOtherSessions: appBackedWrite(
      "securitySessions:revokeOtherAuthkitSessions"
    ),
    revokeSession: appBackedWrite("securitySessions:revokeAuthkitSession", {
      input: (call) => ({ sessionId: param(call, "sessionId") }),
      output: noContent,
    }),
    disconnectConnection: appBackedWrite(
      "workosConsents:disconnectConnection",
      {
        input: (call) => ({ consentId: param(call, "consentId") }),
        output: noContent,
      }
    ),
    createCheckout: appBackedWrite("billing:createCheckoutLink", {
      input: (call) => parseInput(CheckoutRequest, bodyObject(call)),
      output: (url) => v1Json(200, { url }),
    }),
    createBillingPortal: appBackedWrite("billing:createCustomerPortal", {
      output: (url) => v1Json(200, { url }),
    }),
    setEmailSaving: async (call) => {
      const { enabled } = parseInput(SetEmailSavingRequest, call.body);
      await appBackedWrite(
        enabled ? "inbound/settings:enable" : "inbound/settings:disable"
      )(call);
      // The settings as they now are.
      return await appBackedRead("inbound/settings:getMine")(call.read, call);
    },
  };
