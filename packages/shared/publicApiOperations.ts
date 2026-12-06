import type { PublicApiOperationId } from "./publicApiContract";
import type { components, operations } from "./publicApiTypes";

// Each `/v1` operation's inputs and answer, by operation ID, read from the
// types openapi-typescript writes from the OpenAPI document
// (`publicApiTypes.ts`). Teak's web app calls the API with them.

type Operation<Id extends PublicApiOperationId> = operations[Id];

type Parameters<Id extends PublicApiOperationId> = Operation<Id>["parameters"];

/** The path parameters, by name; `never` for an operation with none. */
export type V1PathParams<Id extends PublicApiOperationId> =
  Parameters<Id> extends { path: infer Path extends object } ? Path : never;

/** The query parameters, by name; `never` for an operation with none. */
export type V1QueryParams<Id extends PublicApiOperationId> =
  Parameters<Id> extends { query?: infer Query extends object } ? Query : never;

/** The JSON body; `never` for an operation that reads none. */
export type V1Body<Id extends PublicApiOperationId> = [
  NonNullable<Operation<Id>["requestBody"]>,
] extends [never]
  ? never
  : NonNullable<Operation<Id>["requestBody"]> extends {
        content: { "application/json": infer Body };
      }
    ? Body
    : never;

type SuccessStatus = 200 | 201 | 202 | 204;

type Answer<Response> = Response extends {
  content: { "application/json": infer Body };
}
  ? Body
  : null;

/** What a success answers: its JSON, or `null` for a 204. */
export type V1Result<Id extends PublicApiOperationId> = {
  [Status in keyof Operation<Id>["responses"]]: Status extends SuccessStatus
    ? Answer<Operation<Id>["responses"][Status]>
    : never;
}[keyof Operation<Id>["responses"]];

type Field<Name extends string, Value> = [Value] extends [never]
  ? { [Key in Name]?: never }
  : { [Key in Name]: Value };

type OptionalField<Name extends string, Value> = [Value] extends [never]
  ? { [Key in Name]?: never }
  : { [Key in Name]?: Value };

/** One call's inputs: path parameters, query and body, as it takes them. */
export type V1Input<Id extends PublicApiOperationId> = Field<
  "params",
  V1PathParams<Id>
> &
  OptionalField<"query", V1QueryParams<Id>> &
  Field<"body", V1Body<Id>>;

/** A schema the OpenAPI document shares, such as `Card` or `Folder`. */
export type V1Schema<Name extends keyof components["schemas"]> =
  components["schemas"][Name];

// Every operation in the contract has its types.
type Missing = Exclude<PublicApiOperationId, keyof operations>;
const _everyOperationTyped: [Missing] extends [never] ? true : Missing = true;
