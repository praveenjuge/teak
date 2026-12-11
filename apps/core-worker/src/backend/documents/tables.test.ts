import { describe, expect, test } from "bun:test";
import { sampleDocument, shapedTables, tableFields } from "../test/documents";
import {
  canonicalJson,
  decodeRow,
  encodeDocument,
  type TableCodec,
} from "./codec";
import { codecFor, DOCUMENT_TABLES } from "./tables";

// Every field of a stored table has a column that gives it back unchanged.

const shaped = new Set(shapedTables);
const fromSchema = DOCUMENT_TABLES.filter((spec) => shaped.has(spec.name));

const fieldsOf = (codec: TableCodec) =>
  codec.columns.map((column) => column.field).sort();

describe("the table map", () => {
  test("maps only tables with a schema", () => {
    const mapped = DOCUMENT_TABLES.map((spec) => spec.name).filter(
      (name) => !name.includes(":")
    );
    expect(mapped.filter((table) => !shaped.has(table))).toEqual([]);
  });

  test("puts one table in each SQL table", () => {
    const sqlTables = DOCUMENT_TABLES.map((spec) => codecFor(spec).name);
    expect(new Set(sqlTables).size).toBe(sqlTables.length);
  });

  test.each(fromSchema.map((spec) => [spec.name, spec] as const))(
    "%s has a column for each field, NOT NULL where it is required",
    (table, spec) => {
      const codec = codecFor(spec);
      const fields = tableFields(table);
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

  test.each(fromSchema.map((spec) => [spec.name, spec] as const))(
    "%s gives every document back unchanged",
    (table, spec) => {
      const codec = codecFor(spec);
      for (const variant of ["full", "other", "sparse"] as const) {
        const document = sampleDocument(table, variant);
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
