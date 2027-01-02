/**
 * Prints native models as Swift: `Codable` structs and string enums that
 * keep a value they don't know, nested under one namespace enum.
 */
import { Array as Arr, Match, Result, String as Str } from "effect";
import type { NativeDeclaration, NativeField, NativeType } from "./ir";
import { type NativeModelRefused, refused } from "./refused";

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
  /** The structs only read from JSON, or only written as it. Debug builds do both, for the tests. */
  readonly decodedOnly?: ReadonlySet<string>;
  readonly encodedOnly?: ReadonlySet<string>;
  readonly encodesNulls?: ReadonlySet<string>;
  readonly jsonType: string;
  readonly mutable?: boolean;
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

const debugOnly = (lines: readonly string[]) =>
  lines.length > 0 ? ["#if DEBUG", ...lines, "#endif"] : [];

const struct = (
  declaration: Extract<NativeDeclaration, { _tag: "Struct" }>,
  options: SwiftOptions
): { readonly lines: string[]; readonly debug: string[] } => {
  const path = declaration.path.join(".");
  const decodedOnly = options.decodedOnly?.has(path) ?? false;
  const encodedOnly = options.encodedOnly?.has(path) ?? false;
  const writesNull = options.encodesNulls?.has(path) ?? false;
  const fields = declaration.fields.map((field) => ({
    field,
    name: swiftIdentifier(field.key),
    type: fieldType(field, writesNull, options),
  }));
  const keyword = options.mutable ? "var" : "let";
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
  const reading =
    clears.length > 0
      ? [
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
      : [];
  const conformances = decodedOnly
    ? "Decodable, Sendable"
    : `${encodedOnly ? "Encodable" : "Codable"}, Sendable, Hashable`;
  const full = [options.namespace, ...declaration.path].join(".");
  const lines = [
    ...docLines(declaration.doc, "    "),
    `    public struct ${name}: ${conformances} {`,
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
    ...(reading.length > 0 && !encodedOnly ? ["", ...reading] : []),
    "    }",
  ];
  const debug = [
    ...(decodedOnly ? [`extension ${full}: Encodable {}`] : []),
    ...(encodedOnly && reading.length === 0
      ? [`extension ${full}: Decodable {}`]
      : []),
    ...(encodedOnly && reading.length > 0
      ? [
          `extension ${full}: Decodable {`,
          ...reading.map((line) => line.slice(4)),
          "}",
        ]
      : []),
  ];
  return { lines, debug };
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

export const swiftDeclaration = (
  declaration: NativeDeclaration,
  options: SwiftOptions
): string => {
  const outer = [options.namespace, ...declaration.path.slice(0, -1)].join(".");
  const { lines, debug } =
    declaration._tag === "Struct"
      ? struct(declaration, options)
      : { lines: enumeration(declaration), debug: [] };
  return [`extension ${outer} {`, ...lines, "}", ...debugOnly(debug)].join(
    "\n"
  );
};

export const swiftDeclarations = (
  declarations: readonly NativeDeclaration[],
  options: SwiftOptions
) =>
  Arr.map(declarations, (declaration) =>
    swiftDeclaration(declaration, options)
  ).join("\n\n");

type Struct = Extract<NativeDeclaration, { _tag: "Struct" }>;

const swiftQueryValue = (
  type: NativeType,
  value: string,
  isEnum: (path: readonly string[]) => boolean
): Result.Result<string, NativeModelRefused> =>
  Match.value(type).pipe(
    Match.tag("String", () => Result.succeed(value)),
    Match.tag("Int", () => Result.succeed(`String(${value})`)),
    Match.tag("Double", () => Result.succeed(`V1Wire.queryNumber(${value})`)),
    Match.tag("Bool", () => Result.succeed(`(${value} ? "true" : "false")`)),
    Match.tag("Named", ({ path }) =>
      isEnum(path)
        ? Result.succeed(`${value}.rawValue`)
        : refused(`A query can't hold the struct ${path.join(".")}`)
    ),
    Match.orElse(({ _tag }) => refused(`A query can't hold a ${_tag}`))
  );

export const swiftQueryConformance = (
  declaration: Struct,
  options: SwiftOptions,
  isEnum: (path: readonly string[]) => boolean
): Result.Result<string, NativeModelRefused> => {
  const name = [options.namespace, ...declaration.path].join(".");
  const lines = declaration.fields.map((field) => {
    const self = `self.${bare(swiftIdentifier(field.key))}`;
    const key = swiftString(field.key);
    const optional = field.optionalKey || field.nullable;
    const source = optional ? "value" : self;
    const append =
      field.type._tag === "List"
        ? swiftQueryValue(field.type.item, "$0", isEnum).pipe(
            Result.map(
              (value) =>
                `items += ${source}.map { QueryItem(${key}, ${value}) }`
            )
          )
        : swiftQueryValue(field.type, source, isEnum).pipe(
            Result.map((value) => `items.append(QueryItem(${key}, ${value}))`)
          );
    return append.pipe(
      Result.map((line) =>
        optional
          ? `        if let value = ${self} { ${line} }`
          : `        ${line}`
      )
    );
  });
  return Result.all(lines).pipe(
    Result.map((items) =>
      [
        `extension ${name}: ${options.namespace}.Query {`,
        `    public var items: [${options.namespace}.QueryItem] {`,
        `        typealias QueryItem = ${options.namespace}.QueryItem`,
        "        var items: [QueryItem] = []",
        ...items,
        "        return items",
        "    }",
        "}",
      ].join("\n")
    )
  );
};

export interface SwiftRequest {
  readonly answer: string;
  readonly body: string | undefined;
  readonly id: string;
  readonly parameters: readonly string[];
  readonly query:
    { readonly type: string; readonly required: boolean } | undefined;
}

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
