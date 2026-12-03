import { convexToJson, type Value } from "convex/values";

// A function's arguments checked against its validator, as Convex checks
// them before it runs a function. The validator is the JSON
// `exportArgs()` gives (`convex/values`' `Validator.json`). A refusal is an
// `ArgumentValidationError`, the name `convexFailureKind` reads.

interface FieldJson {
  fieldType: ValidatorJson;
  optional: boolean;
}

type ValidatorJson =
  | {
      type:
        | "any"
        | "boolean"
        | "bigint"
        | "bytes"
        | "null"
        | "number"
        | "string";
    }
  | { type: "array"; value: ValidatorJson }
  | { type: "id"; tableName: string }
  | { type: "literal"; value: unknown }
  | { type: "object"; value: Record<string, FieldJson> }
  | { type: "record"; keys: ValidatorJson; values: FieldJson }
  | { type: "union"; value: ValidatorJson[] };

export class ArgumentValidationError extends Error {
  constructor(reason: string, path: string, value: unknown) {
    const shown = (() => {
      try {
        return JSON.stringify(convexToJson(value as Value));
      } catch {
        return String(value);
      }
    })();
    // Convex's first line, then where and what (its own detail differs).
    super(
      `ArgumentValidationError: ${reason}\n\nPath: ${path || "."}\nValue: ${shown}`
    );
    this.name = "ArgumentValidationError";
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  Object.getPrototypeOf(value) === Object.prototype;

const fail = (reason: string, path: string, value: unknown): never => {
  throw new ArgumentValidationError(reason, path, value);
};

// A Convex document ID: lowercase base32, as Convex writes them.
const CONVEX_ID = /^[0-9a-z]{31,37}$/u;

const check = (
  validator: ValidatorJson,
  value: unknown,
  path: string
): void => {
  switch (validator.type) {
    case "any":
      return;
    case "null":
      if (value !== null) {
        fail("Value does not match validator v.null()", path, value);
      }
      return;
    case "boolean":
      if (typeof value !== "boolean") {
        fail("Value does not match validator v.boolean()", path, value);
      }
      return;
    case "number":
      if (typeof value !== "number") {
        fail("Value does not match validator v.number()", path, value);
      }
      return;
    case "bigint":
      if (typeof value !== "bigint") {
        fail("Value does not match validator v.int64()", path, value);
      }
      return;
    case "string":
      if (typeof value !== "string") {
        fail("Value does not match validator v.string()", path, value);
      }
      return;
    case "bytes":
      if (!(value instanceof ArrayBuffer)) {
        fail("Value does not match validator v.bytes()", path, value);
      }
      return;
    case "id":
      if (typeof value !== "string" || !CONVEX_ID.test(value)) {
        fail(
          `Value does not match validator v.id("${validator.tableName}")`,
          path,
          value
        );
      }
      return;
    case "literal": {
      // A literal's JSON is the value's Convex JSON (`$integer` for int64).
      let same = false;
      try {
        same =
          JSON.stringify(convexToJson(value as Value)) ===
          JSON.stringify(validator.value);
      } catch {
        same = false;
      }
      if (!same) {
        fail(
          `Value does not match validator v.literal(${JSON.stringify(validator.value)})`,
          path,
          value
        );
      }
      return;
    }
    case "array":
      if (!Array.isArray(value)) {
        fail("Value does not match validator v.array()", path, value);
        return;
      }
      for (const [index, item] of value.entries()) {
        check(validator.value, item, `${path}[${index}]`);
      }
      return;
    case "record":
      if (!isPlainObject(value)) {
        fail("Value does not match validator v.record()", path, value);
        return;
      }
      for (const [key, item] of Object.entries(value)) {
        check(validator.keys, key, `${path}.${key}`);
        if (item !== undefined) {
          check(validator.values.fieldType, item, `${path}.${key}`);
        }
      }
      return;
    case "object": {
      if (!isPlainObject(value)) {
        fail("Value does not match validator v.object()", path, value);
        return;
      }
      for (const [key, field] of Object.entries(validator.value)) {
        const item = value[key];
        if (item === undefined) {
          if (!field.optional) {
            fail(
              `Object is missing the required field \`${key}\`. Consider wrapping the field validator in \`v.optional(...)\` if this is expected.`,
              path,
              value
            );
          }
          continue;
        }
        check(field.fieldType, item, `${path}.${key}`);
      }
      for (const key of Object.keys(value)) {
        if (!(key in validator.value) && value[key] !== undefined) {
          fail(
            `Object contains extra field \`${key}\` that is not in the validator.`,
            path,
            value
          );
        }
      }
      return;
    }
    case "union":
      for (const member of validator.value) {
        try {
          check(member, value, path);
          return;
        } catch {
          // Try the next member.
        }
      }
      fail("Value does not match any member of the union", path, value);
      return;
    default:
      return;
  }
};

/** Checks `args` against a function's `exportArgs()` JSON; throws when refused. */
export const validateArgs = (exportedArgs: string, args: unknown) => {
  check(JSON.parse(exportedArgs) as ValidatorJson, args, "");
};
