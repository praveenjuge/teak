import { integer, jsonText, real, text } from "./table";

// Column builders for tables that hold documents. Each table's TypeScript
// keys are the document's field names, so the codec (src/backend/documents/codec.ts)
// turns a document into a row and back from the schema alone:
//
// - `id` and `creationTime` are on every document; the time orders rows made
//   in the same millisecond, so it isn't a card's `createdAt`.
// - A string, number or boolean field is its own column; a missing optional
//   field is NULL.
// - An object, array or untyped field is JSON text; NULL is a missing field
//   and the text `null` a stored null.
//
// Numbers are float64s. An `integer` column still keeps a fraction
// (SQLite stores it as REAL), so integers are for whole-number fields
// (timestamps, counts) and `real` for the rest.

export const systemFields = () => ({
  id: text("id").primaryKey(),
  creationTime: real("creation_time").notNull(),
});

export const whole = (name: string) => integer(name, { mode: "number" });

export const flag = (name: string) => integer(name, { mode: "boolean" });

export const json = <T = unknown>(name: string) => jsonText<T>(name);
