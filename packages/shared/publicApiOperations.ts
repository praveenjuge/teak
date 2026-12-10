import type { z } from "zod";
import type { PUBLIC_API_BODIES } from "./publicApiBodies";
import type {
  PUBLIC_API_OPERATIONS,
  PublicApiOperationId,
} from "./publicApiContract";
import type { COMPONENT_SCHEMAS } from "./publicApiOpenApi/components";
import type { API_OPERATIONS } from "./publicApiOpenApi/document";

// Each `/v1` operation's inputs and answer, by operation ID, read straight
// from the Zod declarations the OpenAPI document is written from. Teak's web
// app calls the API with them. They are the JSON on the wire, so `z.input`.

type Operation<Id extends PublicApiOperationId> = (typeof API_OPERATIONS)[Id];

type PathNames<Path extends string> =
  Path extends `${string}{${infer Name}}${infer Rest}`
    ? Name | PathNames<Rest>
    : never;

/** The path parameters, by name; `never` for an operation with none. */
export type V1PathParams<Id extends PublicApiOperationId> = [
  PathNames<(typeof PUBLIC_API_OPERATIONS)[Id]["path"]>,
] extends [never]
  ? never
  : Record<PathNames<(typeof PUBLIC_API_OPERATIONS)[Id]["path"]>, string>;

/** The query parameters, by name; `never` for an operation with none. */
export type V1QueryParams<Id extends PublicApiOperationId> =
  Operation<Id> extends { query: infer Query extends z.ZodType }
    ? z.input<Query>
    : never;

/** The JSON body; `never` for an operation that reads none. */
export type V1Body<Id extends PublicApiOperationId> =
  Id extends keyof typeof PUBLIC_API_BODIES
    ? z.input<(typeof PUBLIC_API_BODIES)[Id]>
    : Operation<Id> extends { body: infer Body extends z.ZodType }
      ? z.input<Body>
      : never;

/** What a success answers: its JSON, or `null` for a 204. */
export type V1Result<Id extends PublicApiOperationId> =
  Operation<Id> extends { response: infer Response extends z.ZodType }
    ? z.input<Response>
    : null;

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
export type V1Schema<Name extends keyof typeof COMPONENT_SCHEMAS> = z.input<
  (typeof COMPONENT_SCHEMAS)[Name]
>;
