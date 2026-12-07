import shapes from "./tableShapes.json";

// Documents built from each table's shape, so a test covers every field of
// every table without restating them. `tableShapes.json` is every stored
// table's document shape, frozen: a field the backend adds goes into it too,
// or the table tests (src/backend/documents/tables.test.ts) fail.

interface Validator {
  element?: Validator;
  fields?: Record<string, Validator>;
  isOptional: "optional" | "required";
  kind: string;
  members?: Validator[];
  value?: unknown;
}

const tables = shapes as unknown as Record<string, Validator>;

/** The names of every table with a shape. */
export const shapedTables = Object.keys(tables);

/** A table's document shape. */
export const tableShape = (table: string) => {
  const validator = tables[table];
  if (!validator) {
    throw new Error(`no table shape for ${table}`);
  }
  return validator;
};

/**
 * How a document fills its fields:
 * - `full`: every field, booleans true, a union's first member, fractions.
 * - `other`: every field, booleans false, a union's last member, large whole
 *   numbers and text outside ASCII.
 * - `sparse`: required fields only.
 */
export type Variant = "full" | "other" | "sparse";

const sample = (
  validator: Validator,
  path: string,
  variant: Variant
): unknown => {
  const other = variant === "other";
  switch (validator.kind) {
    case "string":
      return other ? `${path} · Ünïcødé 漢字 😀` : `${variant}:${path}`;
    case "id":
      return `${variant}_${path.replace(/\W/g, "_")}`;
    case "float64":
      return other ? 1_733_212_345_678 : 1.5;
    case "boolean":
      return !other;
    case "literal":
      return validator.value;
    case "null":
      return null;
    case "any":
      return { kept: [1, "two", null, { deep: other }] };
    case "array":
      return [sample(validator.element as Validator, `${path}[]`, variant)];
    case "record":
      return {
        key: sample(validator.value as Validator, `${path}.key`, variant),
      };
    case "object":
      return fill(validator, path, variant, false);
    case "union": {
      const members = validator.members ?? [];
      const member = other ? members.at(-1) : members[0];
      return sample(member as Validator, path, variant);
    }
    default:
      throw new Error(`${path}: no sample for ${validator.kind}`);
  }
};

// Only the top level is sparse: a nested object always gets every field.
const fill = (
  validator: Validator,
  path: string,
  variant: Variant,
  top = true
) => {
  const document: Record<string, unknown> = {};
  for (const [field, inner] of Object.entries(validator.fields ?? {})) {
    if (top && variant === "sparse" && inner.isOptional === "optional") {
      continue;
    }
    document[field] = sample(inner, `${path}.${field}`, variant);
  }
  return document;
};

/**
 * A document of `table` in wire JSON form, with `_id` and `_creationTime`,
 * and `overrides` on top (the user key, say).
 */
export const sampleDocument = (
  table: string,
  variant: Variant,
  overrides: Record<string, unknown> = {}
) => ({
  ...fill(tableShape(table), table, variant),
  _id: `${table}_${variant}`,
  _creationTime: variant === "other" ? 1_733_212_345_678 : 1_733_212_345_678.25,
  ...overrides,
});

/** Every field of `table`, and whether it is optional. */
export const tableFields = (table: string) =>
  Object.entries(tableShape(table).fields ?? {}).map(([field, validator]) => ({
    field,
    optional: validator.isOptional === "optional",
  }));
