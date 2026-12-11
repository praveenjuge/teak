// The API guide's operation tables, written from the OpenAPI document so they
// never drift from it. `scripts/generate-openapi.ts` writes them into
// content/docs/(developers)/_generated/, which api.mdx includes.

import { PUBLIC_API_OPERATIONS } from "@teak/api/contract";
import { v1Declaration, v1Security } from "@teak/api/httpApi";
import { operationSlug } from "./referenceRedirects";

interface OpenApiSpec {
  paths: Record<
    string,
    Partial<Record<string, { operationId?: string; summary?: string }>>
  >;
}

type OperationId = keyof typeof PUBLIC_API_OPERATIONS;

const summaries = (spec: OpenApiSpec): Map<string, string> => {
  const found = new Map<string, string>();
  for (const operations of Object.values(spec.paths)) {
    for (const operation of Object.values(operations)) {
      if (operation?.operationId) {
        found.set(operation.operationId, operation.summary ?? "");
      }
    }
  }
  return found;
};

const row = (id: OperationId, summary: string): string => {
  const { method, path } = PUBLIC_API_OPERATIONS[id];
  return `| \`${method} ${path}\` | [${summary}](/reference/operations/${operationSlug(id)}) |`;
};

const table = (
  spec: OpenApiSpec,
  keep: (id: OperationId) => boolean
): string => {
  const summaryOf = summaries(spec);
  const ids = (Object.keys(PUBLIC_API_OPERATIONS) as OperationId[]).filter(
    keep
  );
  const missing = ids.filter((id) => !summaryOf.get(id));
  if (missing.length > 0) {
    throw new Error(
      `OpenAPI operations without a summary: ${missing.join(", ")}`
    );
  }
  return [
    "| Endpoint | What it does |",
    "| --- | --- |",
    ...ids.map((id) => row(id, summaryOf.get(id) ?? "")),
    "",
  ].join("\n");
};

const isAppOperation = (id: OperationId): boolean =>
  v1Security(id) === "session" || v1Declaration(id).forApps === true;

/** Operations any API key or OAuth token can call. */
export const publicOperationsTable = (spec: OpenApiSpec): string =>
  table(spec, (id) => !isAppOperation(id));

/** Operations only Teak's own apps call (`session`, or `forApps`). */
export const appOperationsTable = (spec: OpenApiSpec): string =>
  table(spec, isAppOperation);
