import type { Schema } from "effect";
import type { PUBLIC_API_BODIES } from "../bodies";
import type { PUBLIC_API_OPERATIONS, PublicApiOperationId } from "../contract";
import { accountOperations } from "./account";
import { cardHelperOperations } from "./cardHelpers";
import { cardOperations } from "./cards";
import { exportOperations } from "./exports";
import { folderOperations } from "./folders";
import { highlightOperations } from "./highlights";
import { metaOperations } from "./meta";
import { organizingOperations } from "./organizing";
import { tagOperations } from "./tags";
import { transferOperations } from "./transfers";

/** Every `/v1` operation, by area: `TeakApi` has a group for each. */
export const API_AREAS = {
  meta: metaOperations,
  cards: cardOperations,
  tags: tagOperations,
  folders: folderOperations,
  highlights: highlightOperations,
  exports: exportOperations,
  account: accountOperations,
  cardHelpers: cardHelperOperations,
  transfers: transferOperations,
  organizing: organizingOperations,
} as const;

/** The same operations by `operationId` alone. */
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

export type OperationOf<Id extends PublicApiOperationId> =
  (typeof API_OPERATIONS)[Id];

/** The names in an operation's path; `never` for a path with none. */
export type PathNamesOf<Id extends PublicApiOperationId> = NamesIn<
  (typeof PUBLIC_API_OPERATIONS)[Id]["path"]
>;

type NamesIn<Path extends string> =
  Path extends `${string}{${infer Name}}${infer Rest}`
    ? Name | NamesIn<Rest>
    : never;

/** The schema of an operation's query; `never` for one that takes none. */
export type QueryOf<Id extends PublicApiOperationId> =
  OperationOf<Id> extends { query: infer Query extends Schema.Top }
    ? Query
    : never;

/** The schema of an operation's JSON body; `never` for one that reads none. */
export type BodyOf<Id extends PublicApiOperationId> =
  Id extends keyof typeof PUBLIC_API_BODIES
    ? (typeof PUBLIC_API_BODIES)[Id]
    : OperationOf<Id> extends { body: infer Body extends Schema.Top }
      ? Body
      : never;

/** The schema an operation answers with; `never` for one that answers 204. */
export type ResponseOf<Id extends PublicApiOperationId> =
  OperationOf<Id> extends { response: infer Response extends Schema.Top }
    ? Response
    : never;
