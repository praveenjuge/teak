/**
 * The `/v1` schemas the native apps read and send: every operation's answer
 * and JSON body, in `TeakApi`'s order.
 */
import { Array as Arr, type SchemaAST } from "effect";
import { V1_AREAS, v1Endpoint, v1OperationsIn } from "../../src/httpApi";
import { type NativeRoot, typeName } from "./ir";

export interface V1OperationModel {
  readonly answer: string | undefined;
  readonly body: string | undefined;
  readonly id: string;
  readonly method: string;
  /** With `{name}` for each path parameter. */
  readonly path: string;
}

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
  const annotations = (ast as { annotations?: Record<string, unknown> })
    .annotations;
  const identifier = annotations?.identifier;
  return typeof identifier === "string" ? identifier : undefined;
};

export const v1Roots = () => {
  const roots: NativeRoot[] = [];
  const operations: V1OperationModel[] = V1_AREAS.flatMap(v1OperationsIn).map(
    (id) => {
      const endpoint = v1Endpoint(id) as unknown as EndpointShape;
      const success = [...endpoint.success][0]?.ast;
      const payload = [...endpoint.payload.values()][0]?.schemas[0]?.ast;
      const rootName = (ast: SchemaAST.AST, suffix: string) =>
        identifierOf(ast) ?? `${typeName(id)}${suffix}`;
      const answer =
        success && !isNoContent(success)
          ? rootName(success, "Answer")
          : undefined;
      const body = payload ? rootName(payload, "Body") : undefined;
      if (answer && success) {
        roots.push({ name: answer, schema: success });
      }
      if (body && payload) {
        roots.push({ name: body, schema: payload });
      }
      return {
        id,
        method: endpoint.method,
        path: endpoint.path.replace(/:(\w+)/g, "{$1}"),
        answer,
        body,
      };
    }
  );
  return {
    operations,
    roots: Arr.dedupeWith(roots, (a, b) => a.name === b.name) as [
      NativeRoot,
      ...NativeRoot[],
    ],
  };
};
