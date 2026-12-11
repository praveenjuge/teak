/**
 * Prints native models as Kotlin: `@Serializable` data classes and enums
 * that keep a value they don't know, nested under one namespace object.
 */
import { Match, String as Str } from "effect";
import type { NativeDeclaration, NativeField, NativeType } from "./ir";

const KEYWORDS = new Set([
  "as",
  "break",
  "class",
  "continue",
  "do",
  "else",
  "false",
  "for",
  "fun",
  "if",
  "in",
  "interface",
  "is",
  "null",
  "object",
  "package",
  "return",
  "super",
  "this",
  "throw",
  "true",
  "try",
  "typealias",
  "typeof",
  "val",
  "var",
  "when",
  "while",
]);

/** A JSON key as a Kotlin property name. */
export const kotlinIdentifier = (raw: string): string => {
  const name = /^[A-Za-z_][A-Za-z0-9_]*$/.test(raw) ? raw : Str.camelCase(raw);
  const safe = /^[A-Za-z_]/.test(name) ? name : `v${name}`;
  return KEYWORDS.has(safe) ? `\`${safe}\`` : safe;
};

export const kotlinString = (value: string) =>
  JSON.stringify(value).replaceAll("$", "\\$");

export const kdoc = (doc: string | undefined, indent: string) =>
  doc
    ? [
        `${indent}/**`,
        ...doc
          .trim()
          .replaceAll("*/", "*&#47;")
          .split("\n")
          .map((line) => `${indent} *${line ? ` ${line}` : ""}`),
        `${indent} */`,
      ]
    : [];

export interface KotlinOptions {
  /** Structs that write a null they hold (bodies), by path. */
  readonly encodesNulls?: ReadonlySet<string>;
  /** The object every type is nested in. */
  readonly namespace: string;
  /** Query structs, by path: the lines of their `items`. */
  readonly queryItems?: ReadonlyMap<string, readonly string[]>;
}

export const kotlinType = (type: NativeType, options: KotlinOptions): string =>
  Match.value(type).pipe(
    Match.tagsExhaustive({
      String: () => "String",
      Double: () => "Double",
      Int: () => "Long",
      Bool: () => "Boolean",
      Json: () => "JsonElement",
      Named: ({ path }) => [options.namespace, ...path].join("."),
      List: ({ item }) => `List<${kotlinType(item, options)}>`,
      Map: ({ value }) => `Map<String, ${kotlinType(value, options)}>`,
    })
  );

const fieldLine = (
  field: NativeField,
  writesNull: boolean,
  options: KotlinOptions
) => {
  const type = kotlinType(field.type, options);
  const name = kotlinIdentifier(field.key);
  const serialName =
    name.replaceAll("`", "") === field.key
      ? ""
      : `@SerialName(${kotlinString(field.key)}) `;
  const clearable = `${options.namespace}.Clearable<${type}>`;
  const optional = field.optionalKey || field.nullable;
  const declared =
    writesNull && field.nullable
      ? `${clearable}${field.optionalKey ? "? = null" : ""}`
      : `${type}${optional ? "? = null" : ""}`;
  return `${serialName}val ${name}: ${declared},`;
};

interface Node {
  readonly children: Map<string, Node>;
  readonly declaration: NativeDeclaration | undefined;
}

const tree = (declarations: readonly NativeDeclaration[]): Node => {
  const root: Node = { declaration: undefined, children: new Map() };
  for (const declaration of declarations) {
    let node = root;
    for (const segment of declaration.path) {
      const next = node.children.get(segment) ?? {
        declaration: undefined,
        children: new Map(),
      };
      node.children.set(segment, next);
      node = next;
    }
    Object.assign(node, { declaration });
  }
  return root;
};

const printNode = (
  name: string,
  node: Node,
  indent: string,
  options: KotlinOptions
): string[] => {
  const { declaration } = node;
  const nested = [...node.children.entries()].flatMap(([child, childNode]) => [
    "",
    ...printNode(child, childNode, `${indent}    `, options),
  ]);
  if (!declaration) {
    return [`${indent}object ${name} {`, ...nested.slice(1), `${indent}}`];
  }
  if (declaration._tag === "Enum") {
    const entries = declaration.values.map((value) => ({
      value,
      name: Str.pascalCase(value).replace(/^(\d)/, "V$1"),
    }));
    const fallback = entries.some(({ name: entry }) => entry === "Unknown")
      ? "Other"
      : "Unknown";
    const qualified = [options.namespace, ...declaration.path].join(".");
    return [
      ...kdoc(declaration.doc, indent),
      `${indent}@Serializable(with = ${qualified}.Serializer::class)`,
      `${indent}enum class ${name}(val value: String) {`,
      ...entries.map(
        ({ value, name: entry }) =>
          `${indent}    ${entry}(${kotlinString(value)}),`
      ),
      `${indent}    /** A value this version of the app doesn't know yet. */`,
      `${indent}    ${fallback}(""),`,
      `${indent}    ;`,
      "",
      `${indent}    object Serializer : ${options.namespace}.EnumSerializer<${name}>(${kotlinString(qualified)}, ${name}.entries, ${name}.${fallback}, ${name}::value)`,
      "",
      `${indent}    companion object {`,
      `${indent}        /** The entry for a JSON string, or [${fallback}]. */`,
      `${indent}        fun of(value: String): ${name} = entries.firstOrNull { it != ${fallback} && it.value == value } ?: ${fallback}`,
      `${indent}    }`,
      `${indent}}`,
    ];
  }
  const writesNull =
    options.encodesNulls?.has(declaration.path.join(".")) ?? false;
  const items = options.queryItems?.get(declaration.path.join("."));
  const members = [
    ...(items ? items.map((line) => `${indent}    ${line}`) : []),
    ...(items && nested.length > 0 ? [""] : []),
    ...nested.slice(1),
  ];
  const header = items ? `) : ${options.namespace}.Query` : ")";
  return [
    ...kdoc(declaration.doc, indent),
    `${indent}@Serializable`,
    `${indent}data class ${name}(`,
    ...declaration.fields.flatMap((field) => [
      ...kdoc(field.doc, `${indent}    `),
      `${indent}    ${fieldLine(field, writesNull, options)}`,
    ]),
    members.length > 0 ? `${indent}${header} {` : `${indent}${header}`,
    ...(members.length > 0 ? [...members, `${indent}}`] : []),
  ];
};

/** Every declaration, nested as its path says, under the namespace object. */
export const kotlinDeclarations = (
  declarations: readonly NativeDeclaration[],
  options: KotlinOptions
): string[] =>
  [...tree(declarations).children.entries()].flatMap(([name, node]) => [
    "",
    ...printNode(name, node, "    ", options),
  ]);

type Struct = Extract<NativeDeclaration, { _tag: "Struct" }>;

/** How a query parameter's one value is written, as a Kotlin expression. */
const kotlinQueryValue = (
  type: NativeType,
  value: string,
  isEnum: (path: readonly string[]) => boolean
): string =>
  Match.value(type).pipe(
    Match.tag("String", () => value),
    Match.tag("Int", () => `${value}.toString()`),
    Match.tag("Double", () => `V1Wire.queryNumber(${value})`),
    Match.tag("Bool", () => `${value}.toString()`),
    Match.tag("Named", ({ path }) => {
      if (!isEnum(path)) {
        throw new Error(`A query can't hold the struct ${path.join(".")}`);
      }
      return `${value}.value`;
    }),
    Match.orElse(({ _tag }) => {
      throw new Error(`A query can't hold a ${_tag}`);
    })
  );

/**
 * A query struct's `items`: its fields as query parameters, in the schema's
 * order, a list as one pair per value and an absent field as none.
 */
export const kotlinQueryItems = (
  declaration: Struct,
  isEnum: (path: readonly string[]) => boolean
): string[] => {
  const lines = declaration.fields.map((field) => {
    const property = kotlinIdentifier(field.key);
    const key = kotlinString(field.key);
    const optional = field.optionalKey || field.nullable;
    if (field.type._tag === "List") {
      return `        ${property}${optional ? "?" : ""}.forEach { add(${key} to ${kotlinQueryValue(field.type.item, "it", isEnum)}) }`;
    }
    const add = optional
      ? `${property}?.let { add(${key} to ${kotlinQueryValue(field.type, "it", isEnum)}) }`
      : `add(${key} to ${kotlinQueryValue(field.type, property, isEnum)})`;
    return `        ${add}`;
  });
  return [
    "override val items: List<Pair<String, String>>",
    "    get() = buildList {",
    ...lines,
    "    }",
  ];
};

export interface KotlinRequest {
  readonly answer: string;
  readonly body: string | undefined;
  readonly id: string;
  readonly parameters: readonly string[];
  readonly query:
    | { readonly type: string; readonly required: boolean }
    | undefined;
}

/** A function that builds one operation's `Request` from typed arguments. */
export const kotlinRequestFunction = (request: KotlinRequest): string => {
  const parameters = [
    ...request.parameters.map((name) => `${kotlinIdentifier(name)}: String`),
    ...(request.query
      ? [
          `query: ${request.query.type}${request.query.required ? "" : ` = ${request.query.type}()`}`,
        ]
      : []),
    ...(request.body ? [`body: ${request.body}`] : []),
  ];
  const filled = request.parameters
    .map((name) => `${kotlinString(name)} to ${kotlinIdentifier(name)}`)
    .join(", ");
  return `        fun ${kotlinIdentifier(request.id)}(${parameters.join(", ")}): Request<${request.body ?? "Unit"}, ${request.answer}> =\n            Request(Operations.${kotlinIdentifier(request.id)}, ${filled ? `mapOf(${filled})` : "emptyMap()"}, ${request.query ? "query.items" : "emptyList()"}, ${request.body ? "body" : "null"})`;
};
