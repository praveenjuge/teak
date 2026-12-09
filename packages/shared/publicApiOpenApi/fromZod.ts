import { z } from "zod";
import { PUBLIC_API_BODIES } from "../publicApiBodies";
import {
  PUBLIC_API_OPERATION_IDS,
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
  publicApiPathParams,
} from "../publicApiContract";

// Each `/v1` operation is declared once: its method, path and access in
// `PUBLIC_API_OPERATIONS`, its JSON body in `PUBLIC_API_BODIES` (the one the
// Core Worker parses with), and what it does and answers here, as zod.
// `buildOperations` writes the OpenAPI paths and component schemas from them
// with `z.toJSONSchema`; OpenAPI 3.1 takes JSON Schema as it is.

/** Who may call an operation. */
export type OperationSecurity =
  /** An API key or OAuth token: the default. */
  | "key"
  /** WorkOS Connect's own token, for disconnecting an app. */
  | "connect"
  /** No credential. */
  | "none"
  /** Only a Teak app's own sign-in (`access: "session"`). */
  | "session";

export interface ApiOperation {
  /**
   * The JSON body, for the operations the Core Worker still parses by hand
   * or with a schema of its own. Every other body is `PUBLIC_API_BODIES`'.
   */
  body?: z.ZodType;
  description?: string;
  /** Other answers it gives, by status: what each means. */
  errors?: Readonly<Record<number, string>>;
  /** Other success statuses that answer the same `response`. */
  orStatus?: Readonly<Record<number, string>>;
  /**
   * The query parameters, as one object: a field's description is the
   * parameter's, and a field that isn't optional is required. Path
   * parameters come from the operation's path.
   */
  query?: z.ZodObject;
  /** What it answers; left out, it answers 204 with no body. */
  response?: z.ZodType;
  /** What a success means, in a few words. */
  responseDescription?: string;
  /** Who may call it: `key` by default. */
  security?: OperationSecurity;
  /** The success status: 200 by default, 204 without a `response`. */
  status?: number;
  summary: string;
}

/** Operations by `operationId`, as each area of the API declares them. */
export type ApiOperations = Partial<Record<PublicApiOperationId, ApiOperation>>;

type JsonSchema = Record<string, unknown>;

const COMPONENT_REF = "#/components/schemas/";
const LOCAL_ID = "__operation";
const SAFE_INTEGER_BOUNDS = new Set([
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
]);

const SECURITY: Record<OperationSecurity, readonly JsonSchema[]> = {
  connect: [{ connectRevocation: [] }],
  key: [{ bearerAuth: [] }],
  none: [],
  session: [{ session: [] }],
};

export const apiErrorContent = {
  "application/json": { schema: { $ref: `${COMPONENT_REF}ApiError` } },
} as const;

/**
 * Zod's JSON Schema without what OpenAPI doesn't need: the dialect and id
 * lines, the safe-integer bounds `.int()` adds, and an open object's empty
 * `properties`.
 */
const tidy = (schema: unknown): unknown => {
  if (Array.isArray(schema)) {
    return schema.map(tidy);
  }
  if (!schema || typeof schema !== "object") {
    return schema;
  }
  const node: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "$schema" || key === "$id") {
      continue;
    }
    if (
      (key === "minimum" || key === "maximum") &&
      SAFE_INTEGER_BOUNDS.has(value as number)
    ) {
      continue;
    }
    node[key] = tidy(value);
  }
  const open =
    node.additionalProperties &&
    typeof node.additionalProperties === "object" &&
    Object.keys(node.additionalProperties).length === 0;
  if (!open) {
    return node;
  }
  const { properties, ...rest } = node;
  return {
    ...rest,
    additionalProperties: true,
    ...(properties && Object.keys(properties).length > 0 ? { properties } : {}),
  };
};

const jsonOf = (schema: z.ZodType): JsonSchema =>
  tidy(
    z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })
  ) as JsonSchema;

const queryParameters = (query: z.ZodObject) =>
  Object.entries(query.shape).map(([name, field]) => {
    const { description, ...schema } = jsonOf(field as z.ZodType);
    return {
      in: "query",
      name,
      required: !(field as z.ZodType).safeParse(undefined).success,
      ...(description ? { description } : {}),
      ...(schema.type === "array" ? { explode: true, style: "form" } : {}),
      schema,
    };
  });

const pathParameters = (id: PublicApiOperationId) =>
  publicApiPathParams(id).map((name) => ({
    in: "path",
    name,
    required: true,
    schema: { type: "string" },
  }));

const bodyOf = (
  id: PublicApiOperationId,
  operation: ApiOperation
): z.ZodType | undefined => {
  const declared = (PUBLIC_API_BODIES as Partial<Record<string, z.ZodType>>)[
    id
  ];
  if (declared && operation.body) {
    throw new Error(
      `${id}: its body is PUBLIC_API_BODIES'; don't declare it again`
    );
  }
  const body = declared ?? operation.body;
  const reads = "body" in PUBLIC_API_OPERATIONS[id];
  if (Boolean(body) !== reads) {
    throw new Error(
      reads
        ? `${id} reads a body: declare it in PUBLIC_API_BODIES or as \`body\``
        : `${id} reads no body, but one is declared`
    );
  }
  return body;
};

const SESSION_REFUSAL =
  "SESSION_REQUIRED: only a person signed in to a Teak app may do this, not an API key or connected app";

/**
 * The OpenAPI `paths` and component schemas for every operation, in
 * contract order. A schema in `components` is written once there and
 * referenced wherever an operation or another schema uses it.
 */
export const buildOperations = (
  operations: Record<PublicApiOperationId, ApiOperation>,
  components: Readonly<Record<string, z.ZodType>>
) => {
  // One pass of z.toJSONSchema over a registry of the components and every
  // operation's own body and answer, so they share `$ref`s.
  const registry = z.registry<{ id: string }>();
  const componentIds = new Map<z.ZodType, string>();
  for (const [id, schema] of Object.entries(components)) {
    if (componentIds.has(schema)) {
      throw new Error(
        `${id} is the same schema as ${componentIds.get(schema)}`
      );
    }
    componentIds.set(schema, id);
    registry.add(schema, { id });
  }
  const localIds = new Map<z.ZodType, string>();
  const idOf = (schema: z.ZodType): string => {
    const known = componentIds.get(schema) ?? localIds.get(schema);
    if (known) {
      return known;
    }
    const id = `${LOCAL_ID}${localIds.size}`;
    localIds.set(schema, id);
    registry.add(schema, { id });
    return id;
  };
  const bodies = new Map<PublicApiOperationId, string>();
  const responses = new Map<PublicApiOperationId, string>();
  for (const id of PUBLIC_API_OPERATION_IDS) {
    const operation = operations[id];
    const body = bodyOf(id, operation);
    if (body) {
      bodies.set(id, idOf(body));
    }
    if (operation.response) {
      responses.set(id, idOf(operation.response));
    }
  }
  const { schemas } = z.toJSONSchema(registry, {
    io: "input",
    unrepresentable: "any",
    uri: (id) => `${COMPONENT_REF}${id}`,
  }) as { schemas: Record<string, JsonSchema> };
  const written = tidy(schemas) as Record<string, JsonSchema>;
  const local = JSON.stringify(written).match(
    new RegExp(`"${COMPONENT_REF}${LOCAL_ID}\\d+"`)
  );
  if (local) {
    throw new Error(
      `An operation's body or answer is part of another schema (${local[0]}): add it to the components`
    );
  }
  const schemaOf = (id: string): JsonSchema =>
    id.startsWith(LOCAL_ID)
      ? (written[id] as JsonSchema)
      : { $ref: `${COMPONENT_REF}${id}` };

  const paths: Record<string, Record<string, JsonSchema>> = {};
  for (const id of PUBLIC_API_OPERATION_IDS) {
    const operation = operations[id];
    const { method, path } = PUBLIC_API_OPERATIONS[id];
    const security = operation.security ?? "key";
    const parameters = [
      ...pathParameters(id),
      ...(operation.query ? queryParameters(operation.query) : []),
    ];
    const body = bodies.get(id);
    const response = responses.get(id);
    const content = response
      ? { "application/json": { schema: schemaOf(response) } }
      : undefined;
    const success = operation.status ?? (response ? 200 : 204);
    paths[path] ??= {};
    paths[path][method.toLowerCase()] = {
      operationId: id,
      summary: operation.summary,
      ...(operation.description ? { description: operation.description } : {}),
      security: SECURITY[security],
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(body
        ? {
            requestBody: {
              required: true,
              content: { "application/json": { schema: schemaOf(body) } },
            },
          }
        : {}),
      responses: {
        [success]: {
          description:
            operation.responseDescription ?? (response ? "OK" : "Done"),
          ...(content ? { content } : {}),
        },
        ...Object.fromEntries(
          Object.entries(operation.orStatus ?? {}).map(([status, text]) => [
            status,
            { description: text, ...(content ? { content } : {}) },
          ])
        ),
        ...(security === "session"
          ? { 403: { content: apiErrorContent, description: SESSION_REFUSAL } }
          : {}),
        ...Object.fromEntries(
          Object.entries(operation.errors ?? {}).map(([status, text]) => [
            status,
            { content: apiErrorContent, description: text },
          ])
        ),
      },
    };
  }
  const componentSchemas = Object.fromEntries(
    Object.keys(components).map((id) => [id, written[id] as JsonSchema])
  );
  return { paths, schemas: componentSchemas };
};
