// The API guide's operation tables, written from the contract so they
// never drift from it. `scripts/generate-docs-reference.ts` writes them into
// the docs site's content, where api.mdx includes them.

import {
  PUBLIC_API_OPERATION_IDS,
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
} from "../contract";
import { v1Declaration, v1Security } from "../httpApi";
import { operationSlug } from "../operationSlug";

const table = (keep: (id: PublicApiOperationId) => boolean): string =>
  [
    "| Endpoint | What it does |",
    "| --- | --- |",
    ...PUBLIC_API_OPERATION_IDS.filter(keep).map((id) => {
      const { method, path } = PUBLIC_API_OPERATIONS[id];
      return `| \`${method} ${path}\` | [${v1Declaration(id).summary}](/reference/operations/${operationSlug(id)}) |`;
    }),
    "",
  ].join("\n");

const isAppOperation = (id: PublicApiOperationId): boolean =>
  v1Security(id) === "session" || v1Declaration(id).forApps === true;

/** Operations any API key or OAuth token can call. */
export const publicOperationsTable = (): string =>
  table((id) => !isAppOperation(id));

export const appOperationsTable = (): string => table(isAppOperation);
