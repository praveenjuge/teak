import { Schema, SchemaAST, SchemaRepresentation } from "effect";
import { type PublicApiOperationId, publicApiPathParams } from "../contract";

// Each `/v1` operation is declared once: its method, path and access in
// `PUBLIC_API_OPERATIONS`, its JSON body in `PUBLIC_API_BODIES` (the one the
// Core Worker decodes with), and what it does and answers in an area's map,
// in Effect Schema. `TeakApi` (`../httpApi.ts`) is built from them, and
// `OpenApi.fromApi` writes the OpenAPI document from it (`./document.ts`),
// with the helpers here for what Teak's document says its own way.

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
  /**
   * Only Teak's own apps call it, though it needs no session: listed with
   * the apps' operations in the API guide. Every `session` operation is too.
   */
  forApps?: true;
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

export const tidy = (schema: unknown): unknown => {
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

export const queryParameters = (query: Schema.Struct<Schema.Struct.Fields>) => {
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

export const pathParameters = (id: PublicApiOperationId) =>
  publicApiPathParams(id).map((name) => ({
    in: "path",
    name,
    required: true,
    schema: { type: "string" },
  }));

export const SESSION_REFUSAL =
  "SESSION_REQUIRED: only a person signed in to a Teak app may do this, not an API key or connected app";
