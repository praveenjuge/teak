import { describe, expect, test } from "bun:test";
import { COPIED_BY_INDEX, COPIED_BY_PARENT, NOT_COPIED } from "../accountCopy";
import schema from "../schema";

// Moving an account off Convex copies every table it has rows in. A new
// table must be copied or say why not, or a move leaves it behind.

interface TableDefinition {
  indexes: { indexDescriptor: string; fields: string[] }[];
}

const tables = (
  schema as unknown as { tables: Record<string, TableDefinition> }
).tables;

describe("the account copy's table lists", () => {
  test("name every schema table exactly once", () => {
    const listed = [
      ...Object.keys(COPIED_BY_INDEX),
      ...COPIED_BY_PARENT,
      ...Object.keys(NOT_COPIED),
    ];
    expect(listed.sort()).toEqual(Object.keys(tables).sort());
  });

  test.each(Object.entries(COPIED_BY_INDEX))(
    "%s is read by an index that starts with its user key",
    (name, { field, index }) => {
      const found = tables[name]?.indexes.find(
        ({ indexDescriptor }) => indexDescriptor === index
      );
      expect(found?.fields[0]).toBe(field);
    }
  );
});
