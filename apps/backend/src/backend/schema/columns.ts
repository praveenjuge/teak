import { integer, jsonText, real, text } from "./table";

// Column builders for tables that hold documents. TypeScript keys are the
// document's field names, so the codec turns a document into a row and back
// from the schema alone:
//
// - `creationTime` orders rows made in the same millisecond, so it isn't a
//   card's `createdAt`.
// - A missing optional field is NULL. In a JSON column (objects, arrays,
//   untyped) the text `null` is a stored null.
// - Numbers are float64s. An `integer` column still keeps a fraction (SQLite
//   stores it as REAL), so use `real` for anything but whole numbers.

export const systemFields = () => ({
  id: text("id").primaryKey(),
  creationTime: real("creation_time").notNull(),
});

export const whole = (name: string) => integer(name, { mode: "number" });

export const flag = (name: string) => integer(name, { mode: "boolean" });

export const json = <T = unknown>(name: string) => jsonText<T>(name);
