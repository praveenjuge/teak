import type { Schema } from "effect";
import type { PublicApiOperationId } from "./contract";
import type { BodyOf, PathNamesOf, QueryOf, ResponseOf } from "./openapi/areas";
import type { Card, CardListItem } from "./schemas/cards";
import type { Folder, Highlight, TagOperation } from "./schemas/library";

// Each `/v1` operation's inputs and answer, by operation ID, read straight
// from the Effect Schema declarations the OpenAPI document is written from.
// Teak's web app calls the API with them. They are the JSON on the wire, so
// each schema's `Encoded` side.

/**
 * JSON freshly read off the wire belongs to its reader, so its arrays and
 * objects come without Schema's `readonly`.
 */
type Writable<T> = T extends (infer Item)[] | readonly (infer Item)[]
  ? Writable<Item>[]
  : T extends object
    ? { -readonly [Key in keyof T]: Writable<T[Key]> }
    : T;

type Wire<S> = [S] extends [never]
  ? never
  : S extends Schema.Top
    ? Writable<S["Encoded"]>
    : never;

/** The path parameters, by name; `never` for an operation with none. */
export type V1PathParams<Id extends PublicApiOperationId> = [
  PathNamesOf<Id>,
] extends [never]
  ? never
  : Record<PathNamesOf<Id>, string>;

/** The query parameters, by name; `never` for an operation with none. */
export type V1QueryParams<Id extends PublicApiOperationId> = Wire<QueryOf<Id>>;

/** The JSON body; `never` for an operation that reads none. */
export type V1Body<Id extends PublicApiOperationId> = Wire<BodyOf<Id>>;

/** What a success answers: its JSON, or `null` for a 204. */
export type V1Result<Id extends PublicApiOperationId> = [
  ResponseOf<Id>,
] extends [never]
  ? null
  : Wire<ResponseOf<Id>>;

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

interface NamedSchemas {
  Card: typeof Card;
  CardListItem: typeof CardListItem;
  Folder: typeof Folder;
  Highlight: typeof Highlight;
  TagOperation: typeof TagOperation;
}

/** One of the shared schemas Teak's web app names by itself. */
export type V1Schema<Name extends keyof NamedSchemas> = Wire<
  NamedSchemas[Name]
>;
