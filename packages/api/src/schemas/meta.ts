import { PUBLIC_API_ERROR_CODES } from "@teak/shared/publicApiContract";
import { Schema } from "effect";
import { documented, Url } from "../schema";

// The API's error body, its health and discovery answers, and the caller's
// identity. The OpenAPI document is written from these (`../openapi`).

export const ApiError = Schema.Struct({
  code: Schema.String,
  error: Schema.String,
  retryAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
}).annotate({ identifier: "ApiError" });

/** Every `code` an error body can carry today. */
export const ApiErrorCode = Schema.Literals(PUBLIC_API_ERROR_CODES).annotate({
  identifier: "ErrorCode",
  description:
    "Why the API refused a request. A client keeps a code it doesn't know rather than fail, so new codes can be added.",
});

/**
 * {@link ApiError} with its `code` read as an {@link ApiErrorCode}: what a
 * client that knows the codes reads a refusal as. The served schema keeps
 * `code` a string, so a new code never breaks an older client's decoding.
 */
export const KnownApiError = Schema.Struct({
  ...ApiError.fields,
  code: ApiErrorCode,
}).annotate({ identifier: "ApiError" });

export const HealthResponse = Schema.Struct({
  service: Schema.String,
  status: Schema.String,
  version: Schema.String,
}).annotate({ identifier: "HealthResponse" });

export const DiscoveryResponse = Schema.Struct({
  auth: Schema.String,
  endpoints: Schema.Array(Schema.String),
  mcp: Schema.Struct({
    auth: Schema.String,
    endpoint: Schema.String,
    transport: Schema.String,
  }),
  version: Schema.String,
}).annotate({ identifier: "DiscoveryResponse" });

export const Me = Schema.Struct({
  data: Schema.Struct({
    id: Schema.String.annotate({ description: "Permanent Teak owner ID" }),
    email: Schema.String.check(documented({ format: "email" })),
    name: Schema.optionalKey(Schema.String),
    cardCount: Schema.optionalKey(
      Schema.Finite.annotate({ description: "Cards outside Trash" })
    ),
    cardLimit: Schema.optionalKey(
      Schema.NullOr(Schema.Finite).annotate({
        description: "Free plan card limit; null on Pro",
      })
    ),
    canCreateCard: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Whether a new card would be saved: always on Pro, under the limit on Free",
      })
    ),
    plan: Schema.optionalKey(Schema.Literals(["free", "pro"])),
    locale: Schema.String.annotate({
      description:
        "The account's Teak language, chosen in Settings: a BCP 47 code such as en, de or pt-BR. More languages may be added, so treat an unknown code as English.",
    }),
    setupStartedAt: Schema.optionalKey(
      Schema.NullOr(Schema.Finite).annotate({
        description:
          "While a new account's sample cards are being added, when that started (Unix ms); null otherwise",
      })
    ),
    settingsUrl: Schema.optionalKey(
      Url.annotate({
        description:
          "Teak web Settings, where plan, billing, API keys and import live",
      })
    ),
  }),
});
