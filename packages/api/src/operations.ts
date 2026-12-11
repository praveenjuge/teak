import type {
  PUBLIC_API_OPERATIONS,
  PublicApiOperationId,
} from "@teak/shared/publicApiContract";
import type { Schema } from "effect";
import type { PUBLIC_API_BODIES } from "./bodies";
import type { COMPONENT_SCHEMAS } from "./openapi/components";
import type { API_OPERATIONS } from "./openapi/document";

// Each `/v1` operation's inputs and answer, by operation ID, read straight
// from the Effect Schema declarations the OpenAPI document is written from.
// Teak's web app calls the API with them. They are the JSON on the wire, so
// each schema's `Encoded` side.

type Operation<Id extends PublicApiOperationId> = (typeof API_OPERATIONS)[Id];

/**
 * JSON freshly read off the wire belongs to its reader, so its arrays and
 * objects come without Schema's `readonly`.
 */
type Writable<T> = T extends (infer Item)[] | readonly (infer Item)[]
  ? Writable<Item>[]
  : T extends object
    ? { -readonly [Key in keyof T]: Writable<T[Key]> }
    : T;

type Wire<S> = S extends Schema.Top ? Writable<S["Encoded"]> : never;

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
  Operation<Id> extends { query: infer Query extends Schema.Top }
    ? Wire<Query>
    : never;

/** The JSON body; `never` for an operation that reads none. */
export type V1Body<Id extends PublicApiOperationId> =
  Id extends keyof typeof PUBLIC_API_BODIES
    ? Wire<(typeof PUBLIC_API_BODIES)[Id]>
    : Operation<Id> extends { body: infer Body extends Schema.Top }
      ? Wire<Body>
      : never;

/** What a success answers: its JSON, or `null` for a 204. */
export type V1Result<Id extends PublicApiOperationId> =
  Operation<Id> extends { response: infer Response extends Schema.Top }
    ? Wire<Response>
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
export type V1Schema<Name extends keyof typeof COMPONENT_SCHEMAS> = Wire<
  (typeof COMPONENT_SCHEMAS)[Name]
>;
