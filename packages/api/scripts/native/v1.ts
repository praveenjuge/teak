/**
 * The `/v1` models the native apps read and send: every operation's answer
 * and JSON body, in `TeakApi`'s order, read from the same Effect Schemas
 * the Core Worker serves `/v1` with.
 */
import { cardTypes } from "@teak/shared/constants";
import { FOLDER_COLORS } from "@teak/shared/folders";
import {
  PUBLIC_API_CARD_SORTS,
  publicApiPathParams,
} from "@teak/shared/publicApiContract";
import { Array as Arr, SchemaAST } from "effect";
import {
  V1_AREAS,
  v1Declaration,
  v1Endpoint,
  v1OperationsIn,
} from "../../src/httpApi";
import { KnownApiError } from "../../src/schemas/meta";
import {
  type NativeModels,
  type NativeRoot,
  type NativeType,
  nativeModels,
  typeName,
} from "./ir";

export interface V1OperationModel {
  readonly answer: NativeType | undefined;
  readonly body: NativeType | undefined;
  readonly id: string;
  readonly method: string;
  /** The path parameters, in the order the path names them. */
  readonly parameters: readonly string[];
  /** With `{name}` for each path parameter. */
  readonly path: string;
  /** Its query parameters, as one struct. */
  readonly query: NativeType | undefined;
  /** Whether the query has a parameter that must be sent. */
  readonly queryRequired: boolean;
}

export interface V1Models extends NativeModels {
  /** Structs a body holds, which write a null they hold rather than leave it out. */
  readonly bodyStructs: ReadonlySet<string>;
  /** The error body, with its `code` read as an `ErrorCode`. */
  readonly error: NativeType;
  readonly operations: readonly V1OperationModel[];
  /** Query structs, by path: each also turns itself into query items. */
  readonly queryStructs: ReadonlySet<string>;
}

const ERROR_ROOT = "ApiError";

const enumKey = (values: readonly string[]) =>
  `enum:${[...values].sort().join("|")}`;

/** Names for shapes several operations share, where the derived one reads badly. */
const SHARED_NAMES: Record<string, string> = {
  [enumKey(cardTypes)]: "CardType",
  [enumKey(FOLDER_COLORS)]: "FolderColor",
  [enumKey(PUBLIC_API_CARD_SORTS)]: "CardSort",
  [enumKey(["exclude", "only"])]: "LibraryArchived",
  GetCardContentAnswerKind: "CardContentKind",
  LinkPreviewImageSize: "Size",
  LinkPreviewMediaItem: "LinkPreviewMedia",
  LinkPreviewMediaItemType: "LinkPreviewMediaType",
  Operation: "BulkCardOperation",
  OperationKind: "TagOperationKind",
  OperationStatus: "TagOperationStatus",
  Status: "TagOperationStatus",
  Outcome: "LibraryRankOutcome",
  Mode: "ImportMode",
  Part: "ImportPart",
  Source: "HighlightSource",
  Similarity: "SimilarityStatus",
  Stage: "ExportStage",
};

interface EndpointShape {
  readonly method: string;
  readonly path: string;
  readonly payload: ReadonlyMap<
    string,
    { readonly schemas: readonly { readonly ast: SchemaAST.AST }[] }
  >;
  readonly success: ReadonlySet<{ readonly ast: SchemaAST.AST }>;
}

const isNoContent = (ast: SchemaAST.AST) =>
  ast._tag === "Void" || ast._tag === "Undefined";

const identifierOf = (ast: SchemaAST.AST): string | undefined => {
  const identifier = (ast as { annotations?: Record<string, unknown> })
    .annotations?.identifier;
  return typeof identifier === "string" ? identifier : undefined;
};

export const v1Models = (): V1Models => {
  const roots: NativeRoot[] = [{ name: ERROR_ROOT, schema: KnownApiError.ast }];
  const operations = V1_AREAS.flatMap(v1OperationsIn).map((id) => {
    const endpoint = v1Endpoint(id) as unknown as EndpointShape;
    const success = [...endpoint.success][0]?.ast;
    const payload = [...endpoint.payload.values()][0]?.schemas[0]?.ast;
    const query = v1Declaration(id).query?.ast;
    const root = (ast: SchemaAST.AST | undefined, suffix: string) => {
      if (!ast || isNoContent(ast)) {
        return;
      }
      const name = identifierOf(ast) ?? `${typeName(id)}${suffix}`;
      roots.push({ name, schema: ast });
      return name;
    };
    return {
      id,
      method: endpoint.method,
      parameters: publicApiPathParams(id),
      path: endpoint.path.replace(/:(\w+)/g, "{$1}"),
      answer: root(success, "Answer"),
      body: root(payload, "Body"),
      query: root(query, "Query"),
      queryRequired:
        query?._tag === "Objects" &&
        query.propertySignatures.some(
          (property) => !SchemaAST.isOptional(property.type)
        ),
    };
  });
  const unique = Arr.dedupeWith(roots, (a, b) => a.name === b.name);
  const models = nativeModels(unique as [NativeRoot, ...NativeRoot[]], {
    sharedNames: SHARED_NAMES,
  });
  const typeOf = new Map(models.roots.map((root) => [root.name, root.type]));
  const byPath = new Map(
    models.declarations.map((declaration) => [
      declaration.path.join("."),
      declaration,
    ])
  );

  const bodyStructs = new Set<string>();
  const reach = (type: NativeType | undefined): void => {
    if (!type) {
      return;
    }
    if (type._tag === "List") {
      reach(type.item);
      return;
    }
    if (type._tag === "Map") {
      reach(type.value);
      return;
    }
    if (type._tag !== "Named") {
      return;
    }
    const key = type.path.join(".");
    const declaration = byPath.get(key);
    if (declaration?._tag !== "Struct" || bodyStructs.has(key)) {
      return;
    }
    bodyStructs.add(key);
    for (const field of declaration.fields) {
      reach(field.type);
    }
  };

  const resolved = operations.map((operation) => ({
    ...operation,
    answer: operation.answer ? typeOf.get(operation.answer) : undefined,
    body: operation.body ? typeOf.get(operation.body) : undefined,
    query: operation.query ? typeOf.get(operation.query) : undefined,
  }));
  for (const operation of resolved) {
    reach(operation.body);
  }
  const queryStructs = new Set(
    resolved.flatMap((operation) =>
      operation.query?._tag === "Named" ? [operation.query.path.join(".")] : []
    )
  );
  const error = typeOf.get(ERROR_ROOT);
  if (!error) {
    throw new Error("The error body has no native model");
  }
  return { ...models, operations: resolved, bodyStructs, error, queryStructs };
};

/** A sample `/v1` value, and the JSON a native model writes back after reading it. */
export interface V1Sample {
  readonly kept: unknown;
  readonly sent: unknown;
}
