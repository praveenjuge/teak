/**
 * How an MCP tool is written. Most call one operation with its own inputs:
 * `operationTool` works out their name, arguments and call from the
 * operation, so the catalog holds only their words. `tool` writes one by
 * hand, for arguments or a call that differ from the operation's.
 */
import { Schema } from "effect";
import { PUBLIC_API_BODIES } from "../bodies";
import {
  type PUBLIC_API_OPERATIONS,
  type PublicApiOperationCall,
  type PublicApiOperationId,
  type PublicApiQueryValue,
  publicApiPathParams,
} from "../contract";
import type { V1PathParams } from "../operations";
import {
  bodyOf,
  bodyToolSchema,
  confirmSchema,
  idSchema,
  noArguments,
} from "./toolInputs";

export type JsonObject = Record<string, unknown>;

export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
export const WRITES = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
export const IDEMPOTENT_WRITE = { ...WRITES, idempotentHint: true };
export const DESTRUCTIVE = { ...WRITES, destructiveHint: true };
export const IDEMPOTENT_DESTRUCTIVE = { ...DESTRUCTIVE, idempotentHint: true };

export interface TeakTool<Input = never> {
  annotations: typeof READ_ONLY;
  /** The operation the tool calls, with its inputs. */
  call: (input: Input) => PublicApiOperationCall;
  description: string;
  /** A tool result that still failed: some items of a batch, say. */
  isError?: (payload: JsonObject) => boolean;
  name: string;
  schema: Schema.Decoder<Input>;
  /** One line for the model about what happened. */
  summary: (payload: JsonObject, input: Input) => string;
  title: string;
  transform?: (payload: JsonObject, input: Input) => JsonObject;
  /** Whether MCP Apps hosts render the result in Teak's card view. */
  view?: true;
}

type NamedTool<Name extends string> = TeakTool<unknown> & { name: Name };

export const tool = <Input, const Name extends string>(
  definition: TeakTool<Input> & { name: Name }
) => definition as unknown as NamedTool<Name>;

export const definedOnly = (
  query: Record<string, unknown>
): Record<string, PublicApiQueryValue> =>
  Object.fromEntries(
    Object.entries(query).filter(
      (entry): entry is [string, PublicApiQueryValue] => entry[1] !== undefined
    )
  );

type SnakeCase<Text extends string> = Text extends `${infer Head}${infer Tail}`
  ? Head extends Lowercase<Head>
    ? `${Head}${SnakeCase<Tail>}`
    : `_${Lowercase<Head>}${SnakeCase<Tail>}`
  : Text;

/** `getTagOperation` as `teak_v1_get_tag_operation`. */
export type OperationToolName<Id extends PublicApiOperationId> =
  `teak_v1_${SnakeCase<Id>}`;

export const operationToolName = <Id extends PublicApiOperationId>(id: Id) =>
  `teak_v1_${id.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}` as OperationToolName<Id>;

type ParamsOf<Id extends PublicApiOperationId> = [V1PathParams<Id>] extends [
  never,
]
  ? unknown
  : V1PathParams<Id>;

type BodyOf<Id extends PublicApiOperationId> =
  Id extends keyof typeof PUBLIC_API_BODIES
    ? Schema.Struct<(typeof PUBLIC_API_BODIES)[Id]["fields"]>["Type"]
    : unknown;

/** What a write does to the card or folder; a `GET` is read only. */
type Annotations<Id extends PublicApiOperationId> =
  (typeof PUBLIC_API_OPERATIONS)[Id]["method"] extends "GET"
    ? { annotations?: undefined }
    : { annotations: TeakTool["annotations"] };

type OperationToolWords<Name extends string, Input> = Pick<
  TeakTool<Input>,
  "description" | "isError" | "summary" | "title" | "transform" | "view"
> & {
  /** Asks for `confirm: true` before it deletes. */
  confirm?: true;
  /** When the operation's own name would mislead an agent. */
  name?: Name;
};

/**
 * A tool that calls one operation: its arguments are the path parameters
 * and the JSON body's fields (`PUBLIC_API_BODIES`), with `query` for the
 * query parameters it offers and `fields` for a body field it narrows.
 */
export const operationTool = <
  const Id extends PublicApiOperationId,
  const Name extends string = OperationToolName<Id>,
  Query extends Schema.Struct.Fields = Record<never, never>,
  Fields extends Schema.Struct.Fields = Record<never, never>,
>(
  operationId: Id,
  {
    annotations,
    confirm,
    fields,
    name,
    query,
    ...words
  }: OperationToolWords<
    Name,
    ParamsOf<Id> & BodyOf<Id> & Schema.Struct<Query>["Type"]
  > &
    Annotations<Id> & { fields?: Fields; query?: Query }
) => {
  const params = publicApiPathParams(operationId);
  const queryNames = Object.keys(query ?? {});
  const bodyId =
    operationId in PUBLIC_API_BODIES
      ? (operationId as keyof typeof PUBLIC_API_BODIES)
      : null;
  const own: Record<string, Schema.Top> = {
    ...Object.fromEntries(params.map((param) => [param, idSchema])),
    ...query,
    ...fields,
    ...(confirm ? { confirm: confirmSchema } : {}),
  };
  const ownSchema =
    Object.keys(own).length === 0 ? noArguments : Schema.Struct(own);
  return {
    ...words,
    annotations: annotations ?? READ_ONLY,
    call: (input: JsonObject): PublicApiOperationCall => ({
      operationId,
      ...(params.length > 0
        ? {
            params: Object.fromEntries(
              params.map((param) => [param, String(input[param])])
            ),
          }
        : {}),
      ...(queryNames.length > 0
        ? {
            query: definedOnly(
              Object.fromEntries(
                queryNames.map((param) => [param, input[param]])
              )
            ),
          }
        : {}),
      ...(bodyId ? { body: bodyOf(bodyId, input) } : {}),
    }),
    name: name ?? operationToolName(operationId),
    schema: bodyId ? bodyToolSchema(bodyId, own) : ownSchema,
  } as unknown as NamedTool<Name>;
};
