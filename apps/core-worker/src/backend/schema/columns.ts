import { integer, real, text } from "drizzle-orm/sqlite-core";

// Column builders for tables that hold documents. Each table's TypeScript
// keys are the document's field names, so the codec (src/backend/documents/codec.ts)
// turns a document into a row and back from the schema alone:
//
// - `id` and `creationTime` are the document's `_id` and `_creationTime`.
// - A string, number or boolean field is its own column; a missing optional
//   field is NULL.
// - An object, array or untyped field is JSON text; NULL is a missing field
//   and the text `null` a stored null.
//
// Numbers are float64s. An `integer` column still keeps a fraction
// (SQLite stores it as REAL), so integers are for whole-number fields
// (timestamps, counts) and `real` for the rest.

/** A document's `_id` and `_creationTime`. */
export const systemFields = () => ({
  id: text("id").primaryKey(),
  creationTime: real("creation_time").notNull(),
});

/** A whole-number field: a timestamp in ms, a count, an index. */
export const whole = (name: string) => integer(name, { mode: "number" });

/** A boolean field, stored as 0 or 1. */
export const flag = (name: string) => integer(name, { mode: "boolean" });

/** An object, array or untyped field, as JSON text. */
export const json = <T = unknown>(name: string) =>
  text(name, { mode: "json" }).$type<T>();
