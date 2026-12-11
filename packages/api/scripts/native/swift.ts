/**
 * Prints native models as Swift: `Codable` structs and string enums that
 * keep a value they don't know, nested under one namespace enum.
 */
import { Array as Arr, Match, String as Str } from "effect";
import type { NativeDeclaration, NativeField, NativeType } from "./ir";

const KEYWORDS = new Set([
  "Any",
  "Self",
  "associatedtype",
  "as",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "continue",
  "default",
  "defer",
  "deinit",
  "do",
  "else",
  "enum",
  "extension",
  "fallthrough",
  "false",
  "fileprivate",
  "for",
  "func",
  "guard",
  "if",
  "import",
  "in",
  "init",
  "inout",
  "internal",
  "is",
  "let",
  "nil",
  "open",
  "operator",
  "private",
  "precedencegroup",
  "protocol",
  "public",
  "repeat",
  "rethrows",
  "return",
  "self",
  "static",
  "struct",
  "subscript",
  "super",
  "switch",
  "throw",
  "throws",
  "true",
  "try",
  "typealias",
  "var",
  "where",
  "while",
]);

/** A JSON key or enum value as a Swift identifier. */
export const swiftIdentifier = (raw: string): string => {
  const name = /^[A-Za-z_][A-Za-z0-9_]*$/.test(raw) ? raw : Str.camelCase(raw);
  const safe = /^[A-Za-z_]/.test(name) ? name : `v${name}`;
  return KEYWORDS.has(safe) ? `\`${safe}\`` : safe;
};

const bare = (identifier: string) => identifier.replaceAll("`", "");

const swiftString = (value: string) => JSON.stringify(value);

export const docLines = (doc: string | undefined, indent: string) =>
  doc
    ? doc
        .trim()
        .split("\n")
        .map((line) => `${indent}///${line ? ` ${line}` : ""}`)
    : [];

export interface SwiftOptions {
  /** Structs that write a null they hold (bodies), by path. */
  readonly encodesNulls?: ReadonlySet<string>;
  /** What `Json` fields hold. */
  readonly jsonType: string;
  /** `let` for structs only read; `var` for ones the app builds. */
  readonly mutable?: boolean;
  /** The enum every type is nested in. */
  readonly namespace: string;
}

export const swiftType = (type: NativeType, options: SwiftOptions): string =>
  Match.value(type).pipe(
    Match.tagsExhaustive({
      String: () => "String",
      Double: () => "Double",
      Int: () => "Int",
      Bool: () => "Bool",
      Json: () => options.jsonType,
      Named: ({ path }) => [options.namespace, ...path].join("."),
      List: ({ item }) => `[${swiftType(item, options)}]`,
      Map: ({ value }) => `[String: ${swiftType(value, options)}]`,
    })
  );

const fieldType = (
  field: NativeField,
  writesNull: boolean,
  options: SwiftOptions
) => {
  const type = swiftType(field.type, options);
  if (writesNull && field.nullable) {
    const clearable = `${options.namespace}.Clearable<${type}>`;
    return field.optionalKey ? `${clearable}?` : clearable;
  }
  return field.optionalKey || field.nullable ? `${type}?` : type;
};

const struct = (
  declaration: Extract<NativeDeclaration, { _tag: "Struct" }>,
  options: SwiftOptions
): string[] => {
  const writesNull =
    options.encodesNulls?.has(declaration.path.join(".")) ?? false;
  const fields = declaration.fields.map((field) => ({
    field,
    name: swiftIdentifier(field.key),
    type: fieldType(field, writesNull, options),
  }));
  const keyword = options.mutable ? "var" : "let";
  // A key sent as null reads as `.clear`, not as absent.
  const clears = fields.filter(
    ({ field }) => writesNull && field.nullable && field.optionalKey
  );
  const renamed =
    clears.length > 0 ||
    fields.some(({ field, name }) => bare(name) !== field.key);
  const name = declaration.path.at(-1) as string;
  const parameters = fields.map(
    ({ name: fieldName, type }) =>
      `${fieldName}: ${type}${type.endsWith("?") ? " = nil" : ""}`
  );
  return [
    ...docLines(declaration.doc, "    "),
    `    public struct ${name}: Codable, Sendable, Hashable {`,
    ...fields.flatMap(({ field, name: fieldName, type }) => [
      ...docLines(field.doc, "        "),
      `        public ${keyword} ${fieldName}: ${type}`,
    ]),
    "",
    `        public init(${parameters.join(", ")}) {`,
    ...fields.map(
      ({ name: fieldName }) =>
        `            self.${bare(fieldName)} = ${fieldName}`
    ),
    "        }",
    ...(renamed
      ? [
          "",
          "        enum CodingKeys: String, CodingKey {",
          ...fields.map(({ field, name: fieldName }) =>
            bare(fieldName) === field.key
              ? `            case ${fieldName}`
              : `            case ${fieldName} = ${swiftString(field.key)}`
          ),
          "        }",
        ]
      : []),
    ...(clears.length > 0
      ? [
          "",
          "        public init(from decoder: any Decoder) throws {",
          "            let container = try decoder.container(keyedBy: CodingKeys.self)",
          ...fields.map(({ field, name: fieldName, type }) => {
            const key = `.${bare(fieldName)}`;
            const self = `self.${bare(fieldName)}`;
            if (clears.some((clear) => clear.field === field)) {
              return `            ${self} = try container.contains(${key}) ? container.decode(${type.slice(0, -1)}.self, forKey: ${key}) : nil`;
            }
            return type.endsWith("?")
              ? `            ${self} = try container.decodeIfPresent(${type.slice(0, -1)}.self, forKey: ${key})`
              : `            ${self} = try container.decode(${type}.self, forKey: ${key})`;
          }),
          "        }",
        ]
      : []),
    "    }",
  ];
};

const enumeration = (
  declaration: Extract<NativeDeclaration, { _tag: "Enum" }>
): string[] => {
  const cases = declaration.values.map((value) => ({
    value,
    name: swiftIdentifier(Str.camelCase(value)),
  }));
  const fallback = cases.some(({ name }) => bare(name) === "unknown")
    ? "other"
    : "unknown";
  const name = declaration.path.at(-1) as string;
  return [
    ...docLines(declaration.doc, "    "),
    `    public enum ${name}: RawRepresentable, Codable, Sendable, Hashable {`,
    ...cases.map(({ name: caseName }) => `        case ${caseName}`),
    "        /// A value this version of the app doesn't know yet.",
    `        case ${fallback}(String)`,
    "",
    "        /// Every value this version of the app knows, in the schema's order.",
    `        public static let known: [Self] = [${cases.map(({ name: caseName }) => `.${caseName}`).join(", ")}]`,
    "",
    "        public init(rawValue: String) {",
    "            switch rawValue {",
    ...cases.map(
      ({ value, name: caseName }) =>
        `            case ${swiftString(value)}: self = .${caseName}`
    ),
    `            default: self = .${fallback}(rawValue)`,
    "            }",
    "        }",
    "",
    "        public var rawValue: String {",
    "            switch self {",
    ...cases.map(
      ({ value, name: caseName }) =>
        `            case .${caseName}: ${swiftString(value)}`
    ),
    `            case let .${fallback}(value): value`,
    "            }",
    "        }",
    "    }",
  ];
};

/** One declaration, in an extension of the type it's nested in. */
export const swiftDeclaration = (
  declaration: NativeDeclaration,
  options: SwiftOptions
): string => {
  const outer = [options.namespace, ...declaration.path.slice(0, -1)].join(".");
  const body =
    declaration._tag === "Struct"
      ? struct(declaration, options)
      : enumeration(declaration);
  return [`extension ${outer} {`, ...body, "}"].join("\n");
};

export const swiftDeclarations = (
  declarations: readonly NativeDeclaration[],
  options: SwiftOptions
) =>
  Arr.map(declarations, (declaration) =>
    swiftDeclaration(declaration, options)
  ).join("\n\n");

type Struct = Extract<NativeDeclaration, { _tag: "Struct" }>;

/** How a query parameter's one value is written, as a Swift expression. */
const swiftQueryValue = (
  type: NativeType,
  value: string,
  isEnum: (path: readonly string[]) => boolean
): string =>
  Match.value(type).pipe(
    Match.tag("String", () => value),
    Match.tag("Int", () => `String(${value})`),
    Match.tag("Double", () => `V1Wire.queryNumber(${value})`),
    Match.tag("Bool", () => `(${value} ? "true" : "false")`),
    Match.tag("Named", ({ path }) => {
      if (!isEnum(path)) {
        throw new Error(`A query can't hold the struct ${path.join(".")}`);
      }
      return `${value}.rawValue`;
    }),
    Match.orElse(({ _tag }) => {
      throw new Error(`A query can't hold a ${_tag}`);
    })
  );

/**
 * A query struct's conformance to `Query`: its fields as query items, in the
 * schema's order, a list as one item per value and an absent field as none.
 */
export const swiftQueryConformance = (
  declaration: Struct,
  options: SwiftOptions,
  isEnum: (path: readonly string[]) => boolean
): string => {
  const name = [options.namespace, ...declaration.path].join(".");
  const lines = declaration.fields.flatMap((field) => {
    const self = `self.${bare(swiftIdentifier(field.key))}`;
    const key = swiftString(field.key);
    const optional = field.optionalKey || field.nullable;
    const source = optional ? "value" : self;
    const append =
      field.type._tag === "List"
        ? `items += ${source}.map { QueryItem(${key}, ${swiftQueryValue(field.type.item, "$0", isEnum)}) }`
        : `items.append(QueryItem(${key}, ${swiftQueryValue(field.type, source, isEnum)}))`;
    return optional
      ? [`        if let value = ${self} { ${append} }`]
      : [`        ${append}`];
  });
  return [
    `extension ${name}: ${options.namespace}.Query {`,
    `    public var items: [${options.namespace}.QueryItem] {`,
    `        typealias QueryItem = ${options.namespace}.QueryItem`,
    "        var items: [QueryItem] = []",
    ...lines,
    "        return items",
    "    }",
    "}",
  ].join("\n");
};

export interface SwiftRequest {
  readonly answer: string;
  readonly body: string | undefined;
  readonly id: string;
  readonly parameters: readonly string[];
  readonly query:
    | { readonly type: string; readonly required: boolean }
    | undefined;
}

/** A function that builds one operation's `Request` from typed arguments. */
export const swiftRequestFunction = (
  request: SwiftRequest,
  namespace: string
): string => {
  const parameters = [
    ...request.parameters.map((name) => `${swiftIdentifier(name)}: String`),
    ...(request.query
      ? [
          `query: ${request.query.type}${request.query.required ? "" : " = .init()"}`,
        ]
      : []),
    ...(request.body ? [`body: ${request.body}`] : []),
  ];
  const bodyType = request.body ?? `${namespace}.Empty`;
  const filled = request.parameters
    .map((name) => `${swiftString(name)}: ${swiftIdentifier(name)}`)
    .join(", ");
  return [
    `        public static func ${swiftIdentifier(request.id)}(${parameters.join(", ")}) -> Request<${bodyType}, ${request.answer}> {`,
    `            Request(operation: Operations.${swiftIdentifier(request.id)}, parameters: [${filled || ":"}], query: ${request.query ? "query.items" : "[]"}, body: ${request.body ? "body" : "nil"})`,
    "        }",
  ].join("\n");
};
