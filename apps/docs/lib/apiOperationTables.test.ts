import { describe, expect, test } from "bun:test";
import { PUBLIC_API_OPERATIONS } from "@teak/shared/publicApiContract";
import { buildPublicApiOpenApi } from "@teak/shared/publicApiOpenApi/document";
import {
  appOperationsTable,
  publicOperationsTable,
} from "./apiOperationTables";

const spec = buildPublicApiOpenApi();
const rows = (table: string) =>
  table.split("\n").filter((line) => line.startsWith("| `"));

describe("API guide operation tables", () => {
  test("list every operation once, apps' own apart", () => {
    const publicRows = rows(publicOperationsTable(spec));
    const appRows = rows(appOperationsTable(spec));
    expect(publicRows.length + appRows.length).toBe(
      Object.keys(PUBLIC_API_OPERATIONS).length
    );
    expect(publicRows).toContain(
      "| `GET /v1/cards` | [List cards](/reference/operations/list-cards) |"
    );
    expect(appRows).toContain(
      "| `GET /v1/api-keys` | [List API keys](/reference/operations/list-api-keys) |"
    );
    expect(publicRows.join("\n")).not.toContain("/v1/api-keys");
  });
});
