import { z } from "zod";

// What the account operations take and answer, as zod schemas: the backend
// checks request bodies with them and the OpenAPI document describes both
// with `z.toJSONSchema`. Every one is `access: "session"` but
// `getAuthConfig`, which needs no sign-in.

export const AuthConfig = z.object({
  primary: z.literal("workos"),
  signupsDisabled: z.boolean(),
  accountChangesPaused: z.boolean(),
  authKitClientId: z.string().optional(),
  minimumAppVersions: z.object({ android: z.string(), apple: z.string() }),
});

export const BootstrapAccountRequest = z.strictObject({
  authMethod: z.string().max(64).optional(),
  platform: z.enum(["web", "apple", "android"]).optional(),
});

export const BootstrapAccount = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), teakUserId: z.string() }),
  z.object({ status: z.literal("verify_email") }),
  z.object({ status: z.literal("frozen") }),
  z.object({ status: z.literal("quarantined"), reason: z.string() }),
]);

const locale = z
  .string()
  .describe("A language code Teak offers, such as `de` or `pt-BR`");

export const UpdateMeRequest = z.strictObject({ locale });

export const Preferences = z.object({ locale });

const API_KEY_STATUSES = [
  "active",
  "disabled",
  "expired",
  "exhausted",
  "rotating",
] as const;

export const ApiKey = z.object({
  id: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  maskedKey: z.string(),
  access: z.literal("full_access"),
  status: z.enum(API_KEY_STATUSES),
  createdAt: z.number(),
  updatedAt: z.number(),
  lastUsedAt: z.number().nullable(),
});

export const ApiKeyList = z.object({ items: z.array(ApiKey) });

export const CreateApiKeyRequest = z.strictObject({
  name: z.string().max(100).optional(),
});

/** A new or rotated key: the only answer that carries the secret. */
export const NewApiKey = z.object({
  id: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  key: z.string(),
  access: z.literal("full_access"),
  status: z.literal("active"),
  createdAt: z.number(),
});

export const RevokedCount = z.object({
  revokedCount: z.number().int(),
  hasMore: z.boolean(),
});

export const PageInfo = z.object({
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});

export const SignInSession = z.object({
  id: z.string(),
  name: z.string(),
  current: z.boolean(),
  signedInAt: z.number(),
  lastActiveAt: z.number().optional(),
  agent: z
    .object({
      kind: z.enum(["browser", "extension", "unknown"]),
      browser: z.enum(["chrome", "edge", "firefox", "safari"]).optional(),
      os: z
        .enum(["android", "ios", "ipados", "linux", "macos", "windows"])
        .optional(),
    })
    .optional(),
});

export const SignInSessionPage = z.object({
  items: z.array(SignInSession),
  pageInfo: PageInfo,
});

export const Connection = z.object({
  consentId: z.string(),
  clientId: z.string(),
  name: z.string(),
  connectedAt: z.number(),
  lastUsedAt: z.number(),
});

export const ConnectionPage = z.object({
  items: z.array(Connection),
  pageInfo: PageInfo,
});

export const Billing = z.object({
  enabled: z.boolean(),
  subscription: z
    .object({
      endsAt: z
        .string()
        .nullable()
        .describe(
          "When a cancelled Pro plan stops (ISO 8601); null while it renews"
        ),
    })
    .nullable(),
});

export const CheckoutRequest = z.strictObject({ productId: z.string() });

export const BillingLink = z.object({ url: z.string() });

export const EmailSaving = z.object({
  address: z.string(),
  enabled: z.boolean(),
  lastReceivedAt: z.number().nullable(),
  sender: z.string(),
  senderVerified: z.boolean(),
});

export const SetEmailSavingRequest = z.strictObject({ enabled: z.boolean() });
