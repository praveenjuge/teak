import {
  ApiKeyList,
  AuthConfig,
  Billing,
  BillingLink,
  BootstrapAccount,
  BootstrapAccountRequest,
  CheckoutRequest,
  ConnectionPage,
  CreateApiKeyRequest,
  EmailSaving,
  NewApiKey,
  Preferences,
  RevokedCount,
  SetEmailSavingRequest,
  SignInSessionPage,
  UpdateMeRequest,
} from "../publicApiSchemas/account";
import { pathParameter, queryParameter, zodOperation } from "./fromZod";
import type { OpenApiOperations } from "./operations";

const pageParameters = [
  queryParameter("cursor", "pageInfo.nextCursor from the previous page"),
  queryParameter("limit", "Page size, 1 to 100", {
    type: "integer",
    minimum: 1,
    maximum: 100,
  }),
];

/** The account: sign-in, settings, API keys, devices, apps and billing. */
export const accountOperations = {
  getAuthConfig: zodOperation({
    summary: "How Teak's apps sign in",
    description:
      "The AuthKit client the apps sign in with, whether new accounts are open, and the oldest Teak app versions this server serves. Needs no credential.",
    security: "none",
    response: AuthConfig,
  }),
  bootstrapAccount: zodOperation({
    summary: "Link a new sign-in to its Teak account",
    description:
      "Run once after sign-in: links the session's WorkOS user to its Teak account, or makes one while sign-ups are open. `verify_email`, `frozen` and `quarantined` say why the session can't use Teak yet.",
    security: "session",
    body: BootstrapAccountRequest,
    response: BootstrapAccount,
  }),
  updateMe: zodOperation({
    summary: "Change the account's language",
    security: "session",
    body: UpdateMeRequest,
    response: Preferences,
    errors: { 400: "UNSUPPORTED_LOCALE: Teak doesn't offer that language" },
  }),
  deleteMe: zodOperation({
    summary: "Delete the account",
    description:
      "Starts deleting the account and everything in it: cards, files, API keys and sessions. It can't be undone.",
    security: "session",
  }),
  listApiKeys: zodOperation({
    summary: "List API keys",
    description: "The account's API keys that aren't revoked, masked.",
    security: "session",
    response: ApiKeyList,
  }),
  createApiKey: zodOperation({
    summary: "Create an API key",
    description: "The answer is the only time the key's secret is shown.",
    security: "session",
    body: CreateApiKeyRequest,
    status: 201,
    response: NewApiKey,
    errors: { 409: "LIMIT_REACHED: the account has the most keys it can" },
  }),
  revokeAllApiKeys: zodOperation({
    summary: "Revoke every API key",
    description: "Revokes up to 100 keys a call; `hasMore` says call again.",
    security: "session",
    response: RevokedCount,
  }),
  rotateApiKey: zodOperation({
    summary: "Replace an API key's secret",
    description:
      "Issues a new secret for the key; the old one stops working. The answer is the only time the new secret is shown.",
    security: "session",
    parameters: [pathParameter("keyId")],
    response: NewApiKey,
    errors: { 404: "No such key" },
  }),
  revokeApiKey: zodOperation({
    summary: "Revoke an API key",
    security: "session",
    parameters: [pathParameter("keyId")],
    errors: { 404: "No such key" },
  }),
  listSessions: zodOperation({
    summary: "List signed-in devices",
    description:
      "Where the account is signed in, newest first; `current` marks the caller's own session.",
    security: "session",
    parameters: pageParameters,
    response: SignInSessionPage,
  }),
  revokeOtherSessions: zodOperation({
    summary: "Sign out every other device",
    description: "Up to 100 sessions a call; `hasMore` says call again.",
    security: "session",
    response: RevokedCount,
  }),
  revokeSession: zodOperation({
    summary: "Sign out one device",
    security: "session",
    parameters: [pathParameter("sessionId")],
    errors: { 404: "No such session" },
  }),
  listConnections: zodOperation({
    summary: "List connected apps",
    description:
      "The apps signed in with Teak through OAuth (the CLI, Raycast, the browser extensions and others), newest first.",
    security: "session",
    parameters: pageParameters,
    response: ConnectionPage,
  }),
  disconnectConnection: zodOperation({
    summary: "Disconnect an app",
    description: "Signs the app out everywhere; it must be connected again.",
    security: "session",
    parameters: [pathParameter("consentId")],
    errors: { 404: "No such connection" },
  }),
  getBilling: zodOperation({
    summary: "The account's plan",
    description:
      "Whether this server sells plans, and the Pro subscription if there is one.",
    security: "session",
    response: Billing,
  }),
  createCheckout: zodOperation({
    summary: "Start buying Pro",
    description: "A Polar checkout link for the product.",
    security: "session",
    body: CheckoutRequest,
    response: BillingLink,
    errors: { 409: "BILLING_DISABLED: this server doesn't sell plans" },
  }),
  createBillingPortal: zodOperation({
    summary: "Manage the subscription",
    description: "A link to Polar's customer portal.",
    security: "session",
    response: BillingLink,
    errors: { 409: "BILLING_DISABLED: this server doesn't sell plans" },
  }),
  getEmailSaving: zodOperation({
    summary: "Save by email's settings",
    description:
      "The address that saves mail to Teak, whether it's on, and which sender it accepts.",
    security: "session",
    response: EmailSaving,
  }),
  setEmailSaving: zodOperation({
    summary: "Turn Save by email on or off",
    security: "session",
    body: SetEmailSavingRequest,
    response: EmailSaving,
  }),
} satisfies OpenApiOperations;
