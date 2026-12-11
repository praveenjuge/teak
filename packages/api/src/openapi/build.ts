import {
  PUBLIC_API_OPERATION_IDS,
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
  publicApiPathParams,
} from "@teak/shared/publicApiContract";
import { Schema, SchemaAST, SchemaRepresentation } from "effect";
import { PUBLIC_API_BODIES } from "../bodies";

// Each `/v1` operation is declared once: its method, path and access in
// `PUBLIC_API_OPERATIONS`, its JSON body in `PUBLIC_API_BODIES` (the one the
// Core Worker decodes with), and what it does and answers here, in Effect
// Schema. `buildOperations` writes the OpenAPI paths and component schemas
// from them; OpenAPI 3.1 takes JSON Schema as it is.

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
  body?: Schema.Top;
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
  query?: Schema.Struct<Schema.Struct.Fields>;
  /** What it answers; left out, it answers 204 with no body. */
  response?: Schema.Top;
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
const _LOCAL_ID = "__operation";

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
 * Effect's JSON Schema as the document writes it: references point into
 * `components.schemas`, and an open object says so once
 * (`additionalProperties: true`) without an empty `properties`.
 */
const isOpenObject = (schema: unknown): boolean => {
  if (!schema || typeof schema !== "object") {
    return false;
  }
  const { type, additionalProperties, ...rest } = schema as JsonSchema;
  return (
    type === "object" &&
    Object.keys(rest).length === 0 &&
    !!additionalProperties &&
    typeof additionalProperties === "object" &&
    Object.keys(additionalProperties).length === 0
  );
};

const tidy = (schema: unknown): unknown => {
  if (Array.isArray(schema)) {
    return schema.map(tidy);
  }
  if (!schema || typeof schema !== "object") {
    return schema;
  }
  const node: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "$ref" && typeof value === "string") {
      node.$ref = value.replace("#/$defs/", COMPONENT_REF);
      continue;
    }
    node[key] = tidy(value);
  }
  if (
    node.properties &&
    typeof node.properties === "object" &&
    Object.keys(node.properties).length === 0
  ) {
    node.properties = undefined;
  }
  if (Array.isArray(node.required) && node.required.length === 0) {
    node.required = undefined;
  }
  // A check's keywords land in `allOf` entries; fold in those that don't
  // repeat a keyword the node has.
  if (Array.isArray(node.allOf)) {
    const kept: unknown[] = [];
    for (const entry of node.allOf) {
      const keys =
        entry && typeof entry === "object" && !("$ref" in entry)
          ? Object.keys(entry)
          : null;
      if (keys?.every((key) => !(key in node))) {
        Object.assign(node, entry);
      } else {
        kept.push(entry);
      }
    }
    if (kept.length === 0) {
      node.allOf = undefined;
    } else {
      node.allOf = kept;
    }
  }
  // A struct with a rest record (`looseStruct`) compiles to
  // `allOf: [{ type: "object", additionalProperties: {} }]` beside its
  // properties: say "other keys allowed" directly.
  if (
    Array.isArray(node.allOf) &&
    node.allOf.length === 1 &&
    isOpenObject(node.allOf[0])
  ) {
    node.allOf = undefined;
    node.additionalProperties = true;
  }
  // An `example` annotation compiles to `examples: [value]`; OpenAPI
  // readers (and the docs site) look for `example`.
  if (Array.isArray(node.examples) && node.examples.length === 1) {
    node.example = node.examples[0];
    node.examples = undefined;
  }
  // Every integer gets the safe-integer bounds; they say nothing a client
  // needs.
  if (node.type === "integer") {
    if (node.maximum === Number.MAX_SAFE_INTEGER) {
      node.maximum = undefined;
    }
    if (node.minimum === Number.MIN_SAFE_INTEGER) {
      node.minimum = undefined;
    }
  }
  return node;
};

/** Fields a query struct takes, with whether each must be sent. */
const queryFields = (query: Schema.Struct<Schema.Struct.Fields>) =>
  Object.entries(query.fields).map(([name, field]) => ({
    name,
    required: !SchemaAST.isOptional((field as Schema.Top).ast),
    schema: field as Schema.Top,
  }));

/** One JSON Schema per root, sharing one table of definitions. */
const compile = (
  roots: readonly Schema.Top[],
  onExcessProperty: "error" | "ignore"
) => {
  const asts = roots.map((root) => Schema.toCodecJson(root).ast);
  const [first, ...rest] = asts;
  if (!first) {
    return { definitions: {}, schemas: [] as JsonSchema[] };
  }
  const document = SchemaRepresentation.toJsonSchemaMultiDocument(
    SchemaRepresentation.toRepresentations([first, ...rest]),
    { onExcessProperty }
  );
  return {
    definitions: tidy(document.definitions) as Record<string, JsonSchema>,
    schemas: tidy(document.schemas) as JsonSchema[],
  };
};

const queryParameters = (query: Schema.Struct<Schema.Struct.Fields>) => {
  const fields = queryFields(query);
  const { schemas } = compile(
    fields.map(({ schema }) => schema),
    "ignore"
  );
  return fields.map(({ name, required }, index) => {
    const { description, ...schema } = schemas[index] as JsonSchema;
    return {
      in: "query",
      name,
      required,
      ...(description ? { description } : {}),
      ...(schema.type === "array" ? { explode: true, style: "form" } : {}),
      schema,
    };
  });
};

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
): Schema.Top | undefined => {
  const declared = (PUBLIC_API_BODIES as Partial<Record<string, Schema.Top>>)[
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

const identifierOf = (schema: Schema.Top): string | undefined =>
  SchemaAST.resolveIdentifier(schema.ast);

/**
 * The OpenAPI `paths` and component schemas for every operation, in
 * contract order. A component carries its name as its `identifier`, so it is
 * written once under `components.schemas` and referenced wherever an
 * operation or another schema uses it. Request bodies are closed objects
 * (the API refuses fields it doesn't take); answers are open, since fields
 * are added over time.
 */
export const buildOperations = (
  operations: Record<PublicApiOperationId, ApiOperation>,
  components: Readonly<Record<string, Schema.Top>>
) => {
  for (const [name, schema] of Object.entries(components)) {
    const identifier = identifierOf(schema);
    if (identifier !== name) {
      throw new Error(
        `The component ${name} must be annotated with identifier "${name}" (it has ${identifier})`
      );
    }
  }
  const bodies = new Map<PublicApiOperationId, Schema.Top>();
  const responses = new Map<PublicApiOperationId, Schema.Top>();
  for (const id of PUBLIC_API_OPERATION_IDS) {
    const operation = operations[id];
    const body = bodyOf(id, operation);
    if (body) {
      bodies.set(id, body);
    }
    if (operation.response) {
      responses.set(id, operation.response);
    }
  }
  const requestRoots = [...new Set(bodies.values())];
  const answerRoots = [...new Set(responses.values())];
  const requests = compile(requestRoots, "error");
  const answers = compile(answerRoots, "ignore");
  const requestNames = new Set(
    requestRoots.map(identifierOf).filter((name) => name !== undefined)
  );
  const schemaOf = (
    schema: Schema.Top,
    compiled: { schemas: JsonSchema[] },
    roots: Schema.Top[]
  ): JsonSchema => {
    const identifier = identifierOf(schema);
    return identifier && identifier in components
      ? { $ref: `${COMPONENT_REF}${identifier}` }
      : (compiled.schemas[roots.indexOf(schema)] as JsonSchema);
  };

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
      ? {
          "application/json": {
            schema: schemaOf(response, answers, answerRoots),
          },
        }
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
              content: {
                "application/json": {
                  schema: schemaOf(body, requests, requestRoots),
                },
              },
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
  // A component written from the request side is closed, one from the
  // answer side open; components no operation reaches are compiled alone.
  const unreached = Object.keys(components).filter(
    (name) => !(name in requests.definitions || name in answers.definitions)
  );
  const alone = compile(
    unreached.map((name) => components[name] as Schema.Top),
    "ignore"
  );
  const componentSchemas = Object.fromEntries(
    Object.keys(components).map((name) => [
      name,
      (requestNames.has(name)
        ? requests.definitions[name]
        : (answers.definitions[name] ??
          requests.definitions[name] ??
          alone.schemas[unreached.indexOf(name)])) as JsonSchema,
    ])
  );
  return { paths, schemas: componentSchemas };
};
