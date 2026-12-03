import { describe, expect, test } from "bun:test";
import {
  COPIED_FROM_COMPONENTS,
  COPIED_TABLES,
  NOT_COPIED,
} from "@teak/convex/accountCopy";
import schema from "@teak/convex/schema";
import { convexDocument, convexFields } from "../test/convexDocuments";
import {
  canonicalJson,
  decodeRow,
  encodeDocument,
  type TableCodec,
} from "./codec";
import { COPY_SPECS, codecFor } from "./tables";

// Every Convex table has a home in teak-api or a reason to stay behind, and
// every field of a copied table has a column that gives it back unchanged.

const convexTables = Object.keys(
  (schema as unknown as { tables: Record<string, unknown> }).tables
);
const COMPONENTS = new Set<string>(COPIED_FROM_COMPONENTS);
const fromSchema = COPY_SPECS.filter((spec) => !COMPONENTS.has(spec.convex));

const fieldsOf = (codec: TableCodec) =>
  codec.columns.map((column) => column.field).sort();

describe("the table map", () => {
  test("copies exactly the tables Convex's copy reads, once each", () => {
    expect(COPY_SPECS.map((spec) => spec.convex).sort()).toEqual(
      [...COPIED_TABLES].sort()
    );
  });

  test("gives every Convex table a home or a reason to stay", () => {
    const placed = [
      ...fromSchema.map((spec) => spec.convex),
      ...Object.keys(NOT_COPIED),
    ];
    expect(placed.sort()).toEqual([...convexTables].sort());
  });

  test("puts one Convex table in each SQL table", () => {
    const sqlTables = COPY_SPECS.map((spec) => codecFor(spec).name);
    expect(new Set(sqlTables).size).toBe(sqlTables.length);
  });

  test.each(fromSchema.map((spec) => [spec.convex, spec] as const))(
    "%s has a column for each field, NOT NULL where Convex requires it",
    (table, spec) => {
      const codec = codecFor(spec);
      const fields = convexFields(table);
      expect(fieldsOf(codec)).toEqual(
        ["_creationTime", "_id", ...fields.map(({ field }) => field)].sort()
      );
      for (const { field, optional } of fields) {
        const column = codec.columns.find((c) => c.field === field);
        expect({ field, notNull: column?.notNull }).toEqual({
          field,
          notNull: !optional,
        });
      }
    }
  );

  test.each(fromSchema.map((spec) => [spec.convex, spec] as const))(
    "%s gives every document back unchanged",
    (table, spec) => {
      const codec = codecFor(spec);
      for (const variant of ["full", "other", "sparse"] as const) {
        const document = convexDocument(table, variant);
        const encoded = encodeDocument(codec, document);
        if ("error" in encoded) {
          throw new Error(`${variant}: ${encoded.error}`);
        }
        expect(canonicalJson(decodeRow(codec, encoded.row))).toBe(
          canonicalJson(document)
        );
      }
    }
  );
});
