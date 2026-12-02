/**
 * Writes `packages/convex/appApi/openapi.json`, the OpenAPI document of the
 * app API (`packages/convex/shared/appApiContract.ts`), from each function's
 * own argument and return validators. Run it after changing an app function:
 *
 *   bun --no-env-file run scripts/app-api/openapi.ts
 *
 * `scripts/repo/app-api.test.ts` fails while the committed file is stale.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  type AppApiKind,
  appApiOperationId,
  appApiPath,
} from "../../packages/convex/shared/appApiContract";

export const CONVEX_DIR = join(import.meta.dir, "../../packages/convex");
export const APP_OPENAPI_PATH = join(CONVEX_DIR, "appApi/openapi.json");

/** A registered Convex function, as its module exports it. */
export interface RegisteredFunction {
  exportArgs: () => string;
  exportReturns: () => string | null;
  isAction?: boolean;
  isMutation?: boolean;
  isPublic?: boolean;
  isQuery?: boolean;
}

/** The function a name refers to, or undefined when its module has none. */
export const loadFunction = async (
  name: string
): Promise<RegisteredFunction | undefined> => {
  const [module = "", exportName = ""] = name.split(":");
  // The name is one of the contract's own (or a web reference the test
  // checks), never input from a request.
  // eslint-disable-next-line no-unsanitized/method
  const exports = (await import(
    `../../packages/convex/${module}.ts`
  )) as Record<string, unknown>;
  const exported = new Map(Object.entries(exports)).get(exportName) as
    | Partial<RegisteredFunction>
    | undefined;
  return typeof exported?.exportArgs === "function"
    ? (exported as RegisteredFunction)
    : undefined;
};

export const kindOf = (fn: RegisteredFunction): AppApiKind | undefined => {
  if (fn.isQuery) {
    return "query";
  }
  if (fn.isMutation) {
    return "mutation";
  }
  return fn.isAction ? "action" : undefined;
};

type ValidatorJson =
  | { type: "any" | "bigint" | "boolean" | "bytes" | "null" | "number" }
  | { type: "string" }
  | { type: "literal"; value: unknown }
  | { type: "id"; tableName: string }
  | { type: "array"; value: ValidatorJson }
  | { type: "object"; value: Record<string, FieldJson> }
  | { type: "record"; keys: ValidatorJson; values: FieldJson }
  | { type: "union"; value: ValidatorJson[] };
interface FieldJson {
  fieldType: ValidatorJson;
  optional: boolean;
}
type JsonSchema = Record<string, unknown>;

// Convex's JSON encoding of the two values JSON has no type for.
const encodedValue = (key: "$bytes" | "$integer", description: string) => ({
  type: "object",
  description,
  properties: { [key]: { type: "string", contentEncoding: "base64" } },
  required: [key],
  additionalProperties: false,
});

const objectSchema = (fields: Record<string, FieldJson>): JsonSchema => {
  const entries = Object.entries(fields);
  const required = entries
    .filter(([, field]) => !field.optional)
    .map(([key]) => key);
  return {
    type: "object",
    properties: Object.fromEntries(
      entries.map(([key, field]) => [key, schemaOf(field.fieldType)])
    ),
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
};

const unionSchema = (members: ValidatorJson[]): JsonSchema => {
  const literals = members.flatMap((member) =>
    member.type === "literal" ? [member.value] : []
  );
  return literals.length === members.length
    ? { enum: literals }
    : { anyOf: members.map(schemaOf) };
};

/** A Convex validator, as the JSON Schema of its value's JSON encoding. */
export const schemaOf = (validator: ValidatorJson): JsonSchema => {
  switch (validator.type) {
    case "any":
      return {};
    case "bigint":
      return encodedValue("$integer", "A 64-bit integer, little-endian");
    case "bytes":
      return encodedValue("$bytes", "Bytes");
    case "literal":
      return { const: validator.value };
    case "id":
      return { type: "string", "x-convex-table": validator.tableName };
    case "array":
      return { type: "array", items: schemaOf(validator.value) };
    case "object":
      return objectSchema(validator.value);
    case "record":
      return {
        type: "object",
        additionalProperties: schemaOf(validator.values.fieldType),
      };
    case "union":
      return unionSchema(validator.value);
    default:
      return { type: validator.type };
  }
};

const errorResponse = (description: string) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/AppError" } },
  },
});

const ERROR_RESPONSE_SCHEMAS = {
  "400": errorResponse(
    "The function refused its arguments, or threw an error of its own"
  ),
  "401": errorResponse("The function needs a signed-in session"),
  "404": errorResponse("The function threw NOT_FOUND"),
  "409": errorResponse("The function threw a conflict, such as a limit"),
  "413": errorResponse("The edge proxy refused a body over 20 MB"),
  "429": errorResponse("The function's rate limit refused the call"),
  "500": errorResponse("The function failed"),
  "502": errorResponse("The edge proxy couldn't reach Convex; retry"),
  "503": errorResponse("Convex was briefly busy; retry after Retry-After"),
};

const ERROR_RESPONSES = Object.fromEntries(
  Object.keys(ERROR_RESPONSE_SCHEMAS).map((status) => [
    status,
    { $ref: `#/components/responses/Error${status}` },
  ])
);

// An object shape this long, used more than once (a card), is written once
// under components and referred to by a name made from its content.
const MIN_SHARED_SCHEMA_LENGTH = 1000;

const isObjectSchema = (value: unknown): value is JsonSchema =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const visitObjectSchemas = (
  value: unknown,
  visit: (schema: JsonSchema) => JsonSchema
): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => visitObjectSchemas(item, visit));
  }
  if (!isObjectSchema(value)) {
    return value;
  }
  const inner = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      visitObjectSchemas(item, visit),
    ])
  );
  return inner.type === "object" && "properties" in inner
    ? visit(inner)
    : inner;
};

const shareName = (text: string) =>
  `Shape${createHash("sha256").update(text).digest("hex").slice(0, 10)}`;

/**
 * Moves each long shape used more than once under components. It repeats
 * until nothing more moves, so a shape that repeats only once its own
 * repeated parts are references is shared too.
 */
const shareRepeatedSchemas = (operations: Record<string, unknown>) => {
  const shared = new Map<string, JsonSchema>();
  let paths = operations;
  for (;;) {
    const counts = new Map<string, number>();
    visitObjectSchemas(paths, (schema) => {
      const text = JSON.stringify(schema);
      counts.set(text, (counts.get(text) ?? 0) + 1);
      return schema;
    });
    let moved = 0;
    paths = visitObjectSchemas(paths, (schema) => {
      const text = JSON.stringify(schema);
      if (
        text.length < MIN_SHARED_SCHEMA_LENGTH ||
        (counts.get(text) ?? 0) < 2
      ) {
        return schema;
      }
      const name = shareName(text);
      shared.set(name, schema);
      moved += 1;
      return { $ref: `#/components/schemas/${name}` };
    }) as Record<string, unknown>;
    if (moved === 0) {
      return { paths, schemas: shared };
    }
  }
};

// The functions that answer without a session: the settings the sign-in
// screen reads, and the reads of who is signed in, which answer null.
const SESSION_OPTIONAL = [{}, { session: [] }];
const SIGNED_OUT_SECURITY = new Map<AppApiFunctionName, unknown[]>([
  ["auth:getAuthMode", []],
  ["auth:getAuthUser", SESSION_OPTIONAL],
  ["auth:getCardCreationStatus", SESSION_OPTIONAL],
  ["auth:getCurrentUser", SESSION_OPTIONAL],
]);

const operationOf = (
  name: AppApiFunctionName,
  kind: AppApiKind,
  fn: RegisteredFunction
) => {
  const returns = fn.exportReturns();
  if (!returns) {
    throw new Error(`${name} has no return validator`);
  }
  const args = schemaOf(JSON.parse(fn.exportArgs()) as ValidatorJson);
  const security = SIGNED_OUT_SECURITY.get(name);
  return {
    operationId: appApiOperationId(name),
    summary: name,
    tags: [name.slice(0, name.indexOf(":"))],
    "x-convex-function": name,
    "x-convex-kind": kind,
    ...(security ? { security } : {}),
    requestBody: {
      // An empty body is no arguments.
      required: Array.isArray(args.required),
      content: { "application/json": { schema: args } },
    },
    responses: {
      "200": {
        description: "The function's result",
        content: {
          "application/json": {
            schema: schemaOf(JSON.parse(returns) as ValidatorJson),
          },
        },
      },
      ...ERROR_RESPONSES,
    },
  };
};

/** The app API's OpenAPI document, built from the functions themselves. */
export const buildAppOpenApi = async () => {
  const entries = Object.entries(APP_API_FUNCTIONS) as [
    AppApiFunctionName,
    AppApiKind,
  ][];
  const operations: [string, unknown][] = [];
  for (const [name, kind] of entries) {
    const fn = await loadFunction(name);
    if (!fn) {
      throw new Error(`${name} is not a Convex function`);
    }
    operations.push([appApiPath(name), { post: operationOf(name, kind, fn) }]);
  }
  const { paths, schemas } = shareRepeatedSchemas(
    Object.fromEntries(operations)
  );
  return {
    openapi: "3.1.0",
    info: {
      title: "Teak app API",
      version: "1",
      description:
        "The private routes the Teak web, Apple and Android apps call. Each runs one Convex function as the caller's AuthKit session and answers with its result, in Convex's JSON encoding. Not a public API: it changes with the apps. Generated from the functions by scripts/app-api/openapi.ts.",
    },
    servers: [{ url: "https://teakvault.com/api" }],
    security: [{ session: [] }],
    components: {
      securitySchemes: {
        session: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description:
            "The access token of the app's WorkOS AuthKit session. A few functions also answer signed out.",
        },
      },
      schemas: {
        AppError: {
          type: "object",
          properties: {
            code: { type: "string" },
            error: { type: "string" },
            data: { description: "The function's ConvexError data, if any" },
          },
          required: ["code", "error"],
        },
        ...Object.fromEntries(
          [...schemas].sort(([a], [b]) => a.localeCompare(b))
        ),
      },
      responses: Object.fromEntries(
        Object.entries(ERROR_RESPONSE_SCHEMAS).map(([status, response]) => [
          `Error${status}`,
          response,
        ])
      ),
    },
    paths,
  };
};

if (import.meta.main) {
  const document = await buildAppOpenApi();
  await Bun.write(APP_OPENAPI_PATH, `${JSON.stringify(document, null, 2)}\n`);
  const format = spawnSync(
    "bun",
    ["x", "biome", "format", "--write", APP_OPENAPI_PATH],
    { stdio: "inherit" }
  );
  if (format.status !== 0) {
    process.exit(format.status ?? 1);
  }
  console.log(
    `Wrote ${Object.keys(document.paths).length} operations to ${APP_OPENAPI_PATH}`
  );
}
