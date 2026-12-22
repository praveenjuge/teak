import { Option, SchemaAST } from "effect";
import { OpenApi } from "effect/http-api";
import { PUBLIC_API_BODIES } from "../bodies";
import {
  PUBLIC_API_OPERATION_IDS,
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
} from "../contract";
import { TeakApi } from "../httpApi";
import { accountOperations } from "./account";
import {
  type ApiOperation,
  pathParameters,
  queryParameters,
  SESSION_REFUSAL,
  tidy,
} from "./build";
import { cardHelperOperations } from "./cardHelpers";
import { cardOperations } from "./cards";
import { COMPONENT_SCHEMAS, securitySchemes } from "./components";
import { exportOperations } from "./exports";
import { folderOperations } from "./folders";
import { highlightOperations } from "./highlights";
import { metaOperations } from "./meta";
import { organizingOperations } from "./organizing";
import { tagOperations } from "./tags";
import { transferOperations } from "./transfers";

/**
 * Every `/v1` operation's description, query and answer, as each area
 * declares them. The web app reads its types from these (`../operations.ts`).
 */
export const API_OPERATIONS = {
  ...metaOperations,
  ...cardOperations,
  ...tagOperations,
  ...folderOperations,
  ...highlightOperations,
  ...exportOperations,
  ...accountOperations,
  ...cardHelperOperations,
  ...transferOperations,
  ...organizingOperations,
};

type Json = Record<string, unknown>;

const operations = API_OPERATIONS as Record<PublicApiOperationId, ApiOperation>;

/** What each response of an operation means, by status, in order. */
const responseDescriptions = (
  operation: ApiOperation
): [status: string, description: string, error: boolean][] => [
  [
    String(operation.status ?? (operation.response ? 200 : 204)),
    operation.responseDescription ?? (operation.response ? "OK" : "Done"),
    false,
  ],
  ...Object.entries(operation.orStatus ?? {}).map(
    ([status, text]) => [status, text, false] as [string, string, boolean]
  ),
  ...(operation.security === "session"
    ? [["403", SESSION_REFUSAL, true] as [string, string, boolean]]
    : []),
  ...Object.entries(operation.errors ?? {}).map(
    ([status, text]) => [status, text, true] as [string, string, boolean]
  ),
];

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

/** The components request bodies use; every other one is an answer's. */
const REQUEST_COMPONENTS = new Set(
  Object.values(operations)
    .map((operation) => operation.body)
    .concat(Object.values(PUBLIC_API_BODIES))
    .map((body) => (body ? SchemaAST.resolveIdentifier(body.ast) : undefined))
    .filter((name) => name !== undefined)
);

/** One operation as Teak's document writes it. */
const finishOperation = (operation: Json): Json => {
  const id = operation.operationId as PublicApiOperationId;
  const declared = operations[id];
  const parameters = [
    ...pathParameters(id),
    ...(declared.query ? queryParameters(declared.query) : []),
  ];
  const written = operation.responses as Record<string, Json>;
  // An operation that names no error statuses still fails with `ApiError`
  // (the endpoint's default, 500); the document lists only the named ones.
  const responses = Object.fromEntries(
    responseDescriptions(declared).map(([status, description, error]) => {
      const { content } = open(written[status]) as Json;
      return [
        status,
        error
          ? { content, description }
          : { description, ...(content ? { content } : {}) },
      ];
    })
  );
  return {
    operationId: id,
    summary: operation.summary,
    ...(operation.description ? { description: operation.description } : {}),
    security: operation.security,
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(operation.requestBody
      ? {
          requestBody: {
            required: true,
            content: (operation.requestBody as Json).content,
          },
        }
      : {}),
    responses,
  };
};

/** The finished operations, in `PUBLIC_API_OPERATION_IDS` order. */
const inContractOrder = (paths: Record<string, Record<string, Json>>) => {
  const ordered: Record<string, Record<string, Json>> = {};
  for (const id of PUBLIC_API_OPERATION_IDS) {
    const { method, path } = PUBLIC_API_OPERATIONS[id];
    const verb = method.toLowerCase();
    const operation = Option.getOrThrowWith(
      Option.fromUndefinedOr(paths[path]?.[verb]),
      () => new Error(`OpenApi.fromApi wrote no ${method} ${path} (${id})`)
    );
    ordered[path] ??= {};
    ordered[path][verb] = finishOperation(operation);
  }
  return ordered;
};

/**
 * The document `OpenApi.fromApi` writes from `TeakApi`, finished the way
 * Teak's has always read: operations keep their ids, query parameters are
 * documented by what they decode to, each response says what it means,
 * and answers are open objects.
 */
const writeDocument = () => {
  const { components, info, openapi, paths, servers } = OpenApi.fromApi(
    TeakApi
  ) as unknown as Json & {
    components: { schemas: Json };
    paths: Record<string, Record<string, Json>>;
  };
  return JSON.parse(
    JSON.stringify({
      openapi,
      info,
      servers,
      components: {
        schemas: tidy(
          Object.fromEntries(
            Object.keys(COMPONENT_SCHEMAS).map((name) => {
              const schema = components.schemas[name];
              return [
                name,
                REQUEST_COMPONENTS.has(name) ? schema : open(schema),
              ];
            })
          )
        ),
        securitySchemes,
      },
      paths: tidy(inContractOrder(paths)),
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
