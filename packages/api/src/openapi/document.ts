import { Schema, SchemaAST, SchemaRepresentation } from "effect";
import { OpenApi } from "effect/http-api";
import {
  PUBLIC_API_OPERATION_IDS,
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
} from "../contract";
import { TeakApi, v1Declaration } from "../httpApi";

type Json = Record<string, unknown>;

/** An operation as `OpenApi.fromApi` writes it, as far as this reads it. */
interface WrittenOperation {
  description?: string;
  parameters: { in: string }[];
  requestBody?: { content: Record<string, { schema: { $ref?: string } }> };
  responses: Record<string, { content?: unknown }>;
  security: unknown[];
  summary: string;
}

const isOpenObject = (schema: unknown): boolean => {
  if (!schema || typeof schema !== "object") {
    return false;
  }
  const { type, additionalProperties, ...rest } = schema as Json;
  return (
    type === "object" &&
    Object.keys(rest).length === 0 &&
    !!additionalProperties &&
    typeof additionalProperties === "object" &&
    Object.keys(additionalProperties).length === 0
  );
};

/**
 * Effect's JSON Schema as the document writes it: a check's keywords beside
 * the type's, an open object as `additionalProperties: true`, one `example`,
 * and no bounds on an integer that are only JavaScript's own.
 */
const tidy = (schema: unknown): unknown => {
  if (Array.isArray(schema)) {
    return schema.map(tidy);
  }
  if (!schema || typeof schema !== "object") {
    return schema;
  }
  const node: Json = {};
  for (const [key, value] of Object.entries(schema)) {
    node[key] = tidy(value);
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
    node.allOf = kept.length > 0 ? kept : undefined;
  }
  if (
    Array.isArray(node.allOf) &&
    node.allOf.length === 1 &&
    isOpenObject(node.allOf[0])
  ) {
    node.allOf = undefined;
    node.additionalProperties = true;
  }
  if (Array.isArray(node.examples) && node.examples.length === 1) {
    node.example = node.examples[0];
    node.examples = undefined;
  }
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

/** An operation's query parameters, by what each decodes to. */
const queryParameters = (query: Schema.Struct<Schema.Struct.Fields>) =>
  Object.entries(query.fields).map(([name, field]) => {
    const { ast } = Schema.toCodecJson(field as Schema.Top);
    const document = SchemaRepresentation.toJsonSchemaMultiDocument(
      SchemaRepresentation.toRepresentations([ast]),
      { onExcessProperty: "ignore" }
    );
    const { description, ...schema } = tidy(document.schemas[0]) as Json;
    return {
      in: "query",
      name,
      required: !SchemaAST.isOptional((field as Schema.Top).ast),
      description,
      ...(schema.type === "array" ? { explode: true, style: "form" } : {}),
      schema,
    };
  });

const SESSION_REFUSAL =
  "SESSION_REQUIRED: only a person signed in to a Teak app may do this, not an API key or connected app";

/**
 * An answer's schema, open: `fromApi` closes every object
 * (`additionalProperties: false`), but answers gain fields over time, so
 * only request bodies stay closed.
 */
const open = (schema: unknown): unknown => {
  if (Array.isArray(schema)) {
    return schema.map(open);
  }
  if (!schema || typeof schema !== "object") {
    return schema;
  }
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      key === "additionalProperties" && value === false ? true : open(value),
    ])
  );
};

/** What each status of an operation means. */
const statusMeanings = (id: PublicApiOperationId): Record<string, string> => {
  const { errors, orStatus, response, responseDescription, security, status } =
    v1Declaration(id);
  return {
    [status ?? (response ? 200 : 204)]:
      responseDescription ?? (response ? "OK" : "Done"),
    ...orStatus,
    ...(security === "session" ? { 403: SESSION_REFUSAL } : {}),
    ...errors,
  };
};

/**
 * What the declarations say and `fromApi` can't: each status's meaning, and
 * query parameters by what they decode to. An operation that names no error
 * still fails with `ApiError`; the document lists only the named ones.
 */
const finishOperation = (
  id: PublicApiOperationId,
  written: WrittenOperation
): Json => {
  const { query } = v1Declaration(id);
  const parameters = [
    ...written.parameters.filter((parameter) => parameter.in === "path"),
    ...(query ? queryParameters(query) : []),
  ];
  return {
    operationId: id,
    summary: written.summary,
    description: written.description,
    security: written.security,
    parameters: parameters.length > 0 ? parameters : undefined,
    requestBody: written.requestBody,
    responses: Object.fromEntries(
      Object.entries(statusMeanings(id)).map(([status, description]) => [
        status,
        { description, content: open(written.responses[status]?.content) },
      ])
    ),
  };
};

/** The document `OpenApi.fromApi` writes from `TeakApi`, finished. */
const writeDocument = () => {
  const { components, info, openapi, paths, servers } = OpenApi.fromApi(
    TeakApi
  ) as unknown as {
    components: { schemas: Json; securitySchemes: Record<string, Json> };
    info: Json;
    openapi: string;
    paths: Record<string, Record<string, WrittenOperation>>;
    servers: { url: string }[];
  };
  // In `PUBLIC_API_OPERATION_IDS` order, which the docs site lists them in.
  const ordered: Record<string, Record<string, Json>> = {};
  const requests = new Set<string | undefined>();
  for (const id of PUBLIC_API_OPERATION_IDS) {
    const { method, path } = PUBLIC_API_OPERATIONS[id];
    const verb = method.toLowerCase();
    const written = paths[path]?.[verb];
    if (!written) {
      throw new Error(`OpenApi.fromApi wrote no ${method} ${path} (${id})`);
    }
    for (const { schema } of Object.values(
      written.requestBody?.content ?? {}
    )) {
      requests.add(schema.$ref?.split("/").at(-1));
    }
    ordered[path] = {
      ...ordered[path],
      [verb]: finishOperation(id, written),
    };
  }
  const schemas = Object.fromEntries(
    Object.entries(components.schemas).map(([name, schema]) => [
      name,
      requests.has(name) ? schema : open(schema),
    ])
  );
  // Through JSON, which leaves out what is undefined.
  return JSON.parse(
    JSON.stringify({
      openapi,
      info,
      servers,
      components: {
        schemas: tidy(schemas),
        // Written in lower case, as this document always has.
        securitySchemes: Object.fromEntries(
          Object.entries(components.securitySchemes).map(([name, scheme]) => [
            name,
            { ...scheme, scheme: "bearer" },
          ])
        ),
      },
      paths: tidy(ordered),
    })
  ) as {
    components: Json;
    info: Json;
    openapi: string;
    paths: Record<string, Record<string, Json>>;
    servers: { url: string }[];
  };
};

let written: ReturnType<typeof writeDocument> | undefined;

/**
 * The public API's OpenAPI document, which every backend that serves `/v1`
 * answers at `/openapi.json`. `devApiUrl` is the third server it lists: the
 * API a development deployment serves.
 */
export const buildPublicApiOpenApi = (devApiUrl?: string) => {
  written ??= writeDocument();
  return devApiUrl
    ? { ...written, servers: [...written.servers, { url: devApiUrl }] }
    : written;
};
