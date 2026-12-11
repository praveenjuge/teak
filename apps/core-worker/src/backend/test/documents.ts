import { TABLES, type TableName } from "@teak/api/appApi/model";
import { SchemaAST } from "effect";

// Documents built from each table's Schema (`TABLES` in @teak/api), so a
// test covers every field of every table without restating them. A field
// the backend adds goes into the Schema, or the table tests
// (src/backend/documents/tables.test.ts) fail.

interface Validator {
  element?: Validator;
  fields?: Record<string, Validator>;
  isOptional: "optional" | "required";
  kind: string;
  members?: Validator[];
  value?: unknown;
}

/** A field's schema as the shape the samples below are built from. */
const validatorOf = (
  ast: SchemaAST.AST,
  isOptional: Validator["isOptional"] = "required"
): Validator => {
  switch (ast._tag) {
    case "String":
      return { kind: "string", isOptional };
    case "Number":
      return { kind: "float64", isOptional };
    case "Boolean":
      return { kind: "boolean", isOptional };
    case "Null":
      return { kind: "null", isOptional };
    case "Any":
    case "Unknown":
      return { kind: "any", isOptional };
    case "Literal":
      return { kind: "literal", isOptional, value: ast.literal };
    case "Declaration":
      return { kind: "id", isOptional };
    case "Arrays":
      return {
        kind: "array",
        isOptional,
        element: validatorOf(ast.rest[0] as SchemaAST.AST),
      };
    case "Objects":
      return {
        kind: "object",
        isOptional,
        fields: Object.fromEntries(
          ast.propertySignatures.map((property) => [
            String(property.name),
            validatorOf(
              property.type,
              SchemaAST.isOptional(property.type) ? "optional" : "required"
            ),
          ])
        ),
      };
    case "Union": {
      const members = ast.types.filter((member) => member._tag !== "Undefined");
      const [only] = members;
      return members.length === 1 && only
        ? validatorOf(only, isOptional)
        : {
            kind: "union",
            isOptional,
            members: members.map((m) => validatorOf(m)),
          };
    }
    default:
      throw new Error(`no sample shape for a ${ast._tag}`);
  }
};

/** The fields of a table's document, without `_id` and `_creationTime`. */
const shapeOf = (table: TableName): Validator => {
  const { fields = {}, ...shape } = validatorOf(TABLES[table].ast);
  const { _id, _creationTime, ...rest } = fields;
  return { ...shape, fields: rest };
};

/** The names of every table with a schema. */
export const shapedTables = Object.keys(TABLES) as TableName[];

/** A table's document shape. */
export const tableShape = (table: string) => {
  if (!(table in TABLES)) {
    throw new Error(`no table schema for ${table}`);
  }
  return shapeOf(table as TableName);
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
