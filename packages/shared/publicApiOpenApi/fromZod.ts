import { z } from "zod";
import { apiErrorContent, apiKeySecurity } from "./components";

// OpenAPI operations for the operations whose bodies are zod schemas
// (`packages/shared/publicApiSchemas`): the same schemas the backend checks
// requests with, written out by `z.toJSONSchema`. OpenAPI 3.1 takes JSON
// Schema as it is.

/** A schema as JSON Schema, without the `$schema` line OpenAPI doesn't take. */
export const jsonSchema = (schema: z.ZodType): Record<string, unknown> => {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, {
    io: "output",
    unrepresentable: "any",
  });
  return rest;
};

/** A Teak app's AuthKit session, the one credential `access: "session"` takes. */
export const sessionSecurity = [{ session: [] }];

export const pathParameter = (name: string) => ({
  in: "path",
  name,
  required: true,
  schema: { type: "string" },
});

export const queryParameter = (
  name: string,
  description: string,
  schema: Record<string, unknown> = { type: "string" }
) => ({ in: "query", name, required: false, description, schema });

const SESSION_REFUSAL = {
  content: apiErrorContent,
  description:
    "SESSION_REQUIRED: only a person signed in to a Teak app may do this, not an API key or connected app",
};

export interface ZodOperation {
  /** The JSON body it reads, if any. */
  body?: z.ZodType;
  description?: string;
  /** Other answers it gives, by status. */
  errors?: Record<number, string>;
  parameters?: readonly Record<string, unknown>[];
  /**
   * What it answers: a zod schema, or a reference to a shared component
   * schema. Omitted, it answers 204 with no body.
   */
  response?: z.ZodType | { $ref: string };
  /** `session` for an `access: "session"` operation; `none` for no sign-in. */
  security?: "key" | "none" | "session";
  /** The success status; 200 by default (204 without a response). */
  status?: number;
  summary: string;
}

/** An OpenAPI operation object from zod schemas. */
export const zodOperation = ({
  body,
  description,
  errors = {},
  parameters,
  response,
  security = "key",
  status,
  summary,
}: ZodOperation) => {
  const success = status ?? (response ? 200 : 204);
  return {
    summary,
    ...(description ? { description } : {}),
    ...(security === "none"
      ? { security: [] }
      : {
          security: security === "session" ? sessionSecurity : apiKeySecurity,
        }),
    ...(parameters ? { parameters } : {}),
    ...(body
      ? {
          requestBody: {
            required: true,
            content: { "application/json": { schema: jsonSchema(body) } },
          },
        }
      : {}),
    responses: {
      [success]: response
        ? {
            description: "OK",
            content: {
              "application/json": {
                schema: "$ref" in response ? response : jsonSchema(response),
              },
            },
          }
        : { description: "Done" },
      ...(security === "session" ? { 403: SESSION_REFUSAL } : {}),
      ...Object.fromEntries(
        Object.entries(errors).map(([code, text]) => [
          code,
          { content: apiErrorContent, description: text },
        ])
      ),
    },
  };
};
