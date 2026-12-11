/**
 * The `/v1` models the native apps read and send: every operation's answer
 * and JSON body, in `TeakApi`'s order, read from the same Effect Schemas
 * the Core Worker serves `/v1` with.
 */
import { cardTypes } from "@teak/shared/constants";
import { FOLDER_COLORS } from "@teak/shared/folders";
import { Array as Arr, type SchemaAST } from "effect";
import { V1_AREAS, v1Endpoint, v1OperationsIn } from "../../src/httpApi";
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
  /** With `{name}` for each path parameter. */
  readonly path: string;
}

export interface V1Models extends NativeModels {
  /** Structs a body holds, which write a null they hold rather than leave it out. */
  readonly bodyStructs: ReadonlySet<string>;
  readonly operations: readonly V1OperationModel[];
}

const enumKey = (values: readonly string[]) =>
  `enum:${[...values].sort().join("|")}`;

/** Names for shapes several operations share, where the derived one reads badly. */
const SHARED_NAMES: Record<string, string> = {
  [enumKey(cardTypes)]: "CardType",
  [enumKey(FOLDER_COLORS)]: "FolderColor",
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
  const roots: NativeRoot[] = [];
  const operations = V1_AREAS.flatMap(v1OperationsIn).map((id) => {
    const endpoint = v1Endpoint(id) as unknown as EndpointShape;
    const success = [...endpoint.success][0]?.ast;
    const payload = [...endpoint.payload.values()][0]?.schemas[0]?.ast;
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
      path: endpoint.path.replace(/:(\w+)/g, "{$1}"),
      answer: root(success, "Answer"),
      body: root(payload, "Body"),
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
  }));
  for (const operation of resolved) {
    reach(operation.body);
  }
  return { ...models, operations: resolved, bodyStructs };
};

/** A sample `/v1` value, and the JSON a native model writes back after reading it. */
export interface V1Sample {
  readonly kept: unknown;
  readonly sent: unknown;
}
