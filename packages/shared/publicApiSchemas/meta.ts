import { z } from "zod";

// The API's error body, its health and discovery answers, and the caller's
// identity. The OpenAPI document is written from these (`publicApiOpenApi`).

export const ApiError = z.object({
  code: z.string(),
  error: z.string(),
  retryAt: z.number().nullable().optional(),
});

export const HealthResponse = z.object({
  service: z.string(),
  status: z.string(),
  version: z.string(),
});

export const DiscoveryResponse = z.object({
  auth: z.string(),
  endpoints: z.array(z.string()),
  mcp: z.object({
    auth: z.string(),
    endpoint: z.string(),
    transport: z.string(),
  }),
  version: z.string(),
});

export const Me = z.object({
  data: z.object({
    id: z.string().describe("Permanent Teak owner ID"),
    email: z.string().meta({ format: "email" }),
    name: z.string().optional(),
    cardCount: z.number().describe("Cards outside Trash").optional(),
    cardLimit: z
      .number()
      .nullable()
      .describe("Free plan card limit; null on Pro")
      .optional(),
    canCreateCard: z
      .boolean()
      .describe(
        "Whether a new card would be saved: always on Pro, under the limit on Free"
      )
      .optional(),
    plan: z.enum(["free", "pro"]).optional(),
    locale: z
      .string()
      .describe(
        "The account's Teak language, chosen in Settings: a BCP 47 code such as en, de or pt-BR. More languages may be added, so treat an unknown code as English."
      ),
    setupStartedAt: z
      .number()
      .nullable()
      .describe(
        "While a new account's sample cards are being added, when that started (Unix ms); null otherwise"
      )
      .optional(),
    settingsUrl: z
      .url()
      .describe(
        "Teak web Settings, where plan, billing, API keys and import live"
      )
      .optional(),
  }),
});
