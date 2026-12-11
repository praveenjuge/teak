import { Schema } from "effect";
import { strictStruct } from "../schema";

// What the account operations take and answer, as zod schemas: the backend
// checks request bodies with them and the OpenAPI document describes both
// with `z.toJSONSchema`. Every one is `access: "session"` but
// `getAuthConfig`, which needs no sign-in.

export const AuthConfig = Schema.Struct({
  primary: Schema.Literal("workos"),
  signupsDisabled: Schema.Boolean,
  accountChangesPaused: Schema.Boolean,
  authKitClientId: Schema.optionalKey(Schema.String),
  minimumAppVersions: Schema.Struct({
    android: Schema.String,
    apple: Schema.String,
  }),
});

export const BootstrapAccountRequest = strictStruct({
  authMethod: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  platform: Schema.optionalKey(Schema.Literals(["web", "apple", "android"])),
});

export const BootstrapAccount = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ok"), teakUserId: Schema.String }),
  Schema.Struct({ status: Schema.Literal("verify_email") }),
  Schema.Struct({ status: Schema.Literal("frozen") }),
  Schema.Struct({
    status: Schema.Literal("quarantined"),
    reason: Schema.String,
  }),
]);

const locale = Schema.String.annotate({
  description: "A language code Teak offers, such as `de` or `pt-BR`",
});

export const UpdateMeRequest = strictStruct({ locale });

export const Preferences = Schema.Struct({ locale });

const API_KEY_STATUSES = [
  "active",
  "disabled",
  "expired",
  "exhausted",
  "rotating",
] as const;

export const ApiKey = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  keyPrefix: Schema.String,
  maskedKey: Schema.String,
  access: Schema.Literal("full_access"),
  status: Schema.Literals(API_KEY_STATUSES),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  lastUsedAt: Schema.NullOr(Schema.Finite),
});

export const ApiKeyList = Schema.Struct({ items: Schema.Array(ApiKey) });

export const CreateApiKeyRequest = strictStruct({
  name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
});

/** A new or rotated key: the only answer that carries the secret. */
export const NewApiKey = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  keyPrefix: Schema.String,
  key: Schema.String,
  access: Schema.Literal("full_access"),
  status: Schema.Literal("active"),
  createdAt: Schema.Finite,
});

export const RevokedCount = Schema.Struct({
  revokedCount: Schema.Finite.check(Schema.isInt()),
  hasMore: Schema.Boolean,
});

export const PageInfo = Schema.Struct({
  hasMore: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
});

export const SignInSession = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  current: Schema.Boolean,
  signedInAt: Schema.Finite,
  lastActiveAt: Schema.optionalKey(Schema.Finite),
  agent: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literals(["browser", "extension", "unknown"]),
      browser: Schema.optionalKey(
        Schema.Literals(["chrome", "edge", "firefox", "safari"])
      ),
      os: Schema.optionalKey(
        Schema.Literals([
          "android",
          "ios",
          "ipados",
          "linux",
          "macos",
          "windows",
        ])
      ),
    })
  ),
});

export const SignInSessionPage = Schema.Struct({
  items: Schema.Array(SignInSession),
  pageInfo: PageInfo,
});

export const Connection = Schema.Struct({
  consentId: Schema.String,
  clientId: Schema.String,
  name: Schema.String,
  connectedAt: Schema.Finite,
  lastUsedAt: Schema.Finite,
});

export const ConnectionPage = Schema.Struct({
  items: Schema.Array(Connection),
  pageInfo: PageInfo,
});

export const Billing = Schema.Struct({
  enabled: Schema.Boolean,
  subscription: Schema.NullOr(
    Schema.Struct({
      endsAt: Schema.NullOr(Schema.String).annotate({
        description:
          "When a cancelled Pro plan stops (ISO 8601); null while it renews",
      }),
    })
  ),
});

export const CheckoutRequest = strictStruct({ productId: Schema.String });

export const BillingLink = Schema.Struct({ url: Schema.String });

export const EmailSaving = Schema.Struct({
  address: Schema.String,
  enabled: Schema.Boolean,
  lastReceivedAt: Schema.NullOr(Schema.Finite),
  sender: Schema.String,
  senderVerified: Schema.Boolean,
});

export const SetEmailSavingRequest = strictStruct({ enabled: Schema.Boolean });
