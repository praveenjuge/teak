/**
 * The native apps' models, read from Effect Schemas.
 *
 * `SchemaRepresentation` lowers each schema's encoded side (what travels as
 * JSON) to a structural document. This file turns that document into the
 * declarations both emitters (`swift.ts`, `kotlin.ts`) print: structs, string
 * enums, and the types their fields hold.
 *
 * A schema's `identifier` becomes a top-level type. An anonymous object or
 * literal union becomes a type nested in the struct whose field holds it,
 * unless the same shape turns up in more than one place: then it becomes one
 * top-level type every place shares.
 */
import {
  Array as Arr,
  HashMap,
  Match,
  Option,
  Order,
  pipe,
  Record,
  type SchemaAST,
  SchemaRepresentation,
  String as Str,
} from "effect";

/** What a field holds, as both languages spell it. */
export type NativeType =
  | { readonly _tag: "String" }
  | { readonly _tag: "Double" }
  | { readonly _tag: "Int" }
  | { readonly _tag: "Bool" }
  /** Any JSON value: a field that grows without notice. */
  | { readonly _tag: "Json" }
  | { readonly _tag: "Named"; readonly path: readonly string[] }
  | { readonly _tag: "List"; readonly item: NativeType }
  | { readonly _tag: "Map"; readonly value: NativeType };

export interface NativeField {
  readonly doc: string | undefined;
  /** The JSON key. */
  readonly key: string;
  /** The value may be null. */
  readonly nullable: boolean;
  /** The key may be left out. */
  readonly optionalKey: boolean;
  readonly type: NativeType;
}

export type NativeDeclaration =
  | {
      readonly _tag: "Struct";
      /** Its name, with the names of the types it's nested in first. */
      readonly path: readonly string[];
      readonly fields: readonly NativeField[];
      readonly doc: string | undefined;
    }
  | {
      readonly _tag: "Enum";
      readonly path: readonly string[];
      /** The JSON strings it takes, in the schema's order. */
      readonly values: readonly string[];
      readonly doc: string | undefined;
    };

export interface NativeRoot {
  /** The name a root's type is printed under. */
  readonly name: string;
  readonly schema: SchemaAST.AST;
}

export interface NativeModels {
  /** Sorted by path, so a nested type follows the type it's nested in. */
  readonly declarations: readonly NativeDeclaration[];
  readonly roots: readonly {
    readonly name: string;
    readonly type: NativeType;
  }[];
}

export interface NativeModelOptions {
  /**
   * Names for shared shapes, by {@link shapeKey} or by the name one would
   * otherwise get; the rest keep the name they're given.
   */
  readonly sharedNames?: Readonly<Record<string, string>>;
}

/** A struct's or enum's name in the native apps, set on its schema. */
export const NATIVE_NAME = "nativeName";

/**
 * Names a type nested in another can't take: they shadow a type the field
 * declarations need, or mean something else in Swift or Kotlin.
 */
const RESERVED = new Set([
  "Any",
  "Array",
  "Bool",
  "Boolean",
  "Double",
  "Error",
  "Int",
  "List",
  "Long",
  "Map",
  "Nothing",
  "Optional",
  "Protocol",
  "Result",
  "Self",
  "Set",
  "String",
  "Type",
  "Unit",
]);

const Primitive = {
  String: { _tag: "String" },
  Double: { _tag: "Double" },
  Int: { _tag: "Int" },
  Bool: { _tag: "Bool" },
  Json: { _tag: "Json" },
} as const satisfies Record<string, NativeType>;

type Representation = SchemaRepresentation.Representation;

const annotation = (annotations: unknown, key: string): string | undefined => {
  const value = (annotations as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" ? value : undefined;
};

const docOf = (annotations: unknown) => annotation(annotations, "description");

const annotationsOf = (representation: Representation): unknown =>
  "annotations" in representation ? representation.annotations : undefined;

/** A key or literal as a type name: `text_only` → `TextOnly`. */
export const typeName = (value: string): string => {
  const name = Str.pascalCase(value);
  return /^[A-Za-z]/.test(name) ? name : `V${name}`;
};

const isInt = (representation: Representation): boolean =>
  "checks" in representation &&
  representation.checks.some(
    (check) =>
      check._tag === "Filter" &&
      check.representation?.id === "effect/schema/isInt"
  );

const isNull = (representation: Representation) =>
  representation._tag === "Null" ||
  representation._tag === "Undefined" ||
  representation._tag === "Void";

const literalType = (literal: SchemaAST.LiteralValue): NativeType => {
  if (typeof literal === "boolean") {
    return Primitive.Bool;
  }
  if (typeof literal === "number") {
    return Number.isInteger(literal) ? Primitive.Int : Primitive.Double;
  }
  return Primitive.String;
};

/** A list's item type is named after the list, singular where it reads so. */
const itemPath = (path: readonly string[]): readonly string[] => {
  const last = path.at(-1) ?? "Item";
  const singular = Match.value(last).pipe(
    Match.when(Str.endsWith("ies"), (word) => `${word.slice(0, -3)}y`),
    Match.when(Str.endsWith("sses"), (word) => word.slice(0, -2)),
    Match.when(
      (word) => word.endsWith("s") && !word.endsWith("ss"),
      (word) => word.slice(0, -1)
    ),
    Match.orElse((word) => `${word}Item`)
  );
  return [...path.slice(0, -1), singular];
};

/** The name a field's own type takes, nested in the struct at `path`. */
const nestedPath = (path: readonly string[], key: string) => {
  const name = typeName(key);
  return [...path, RESERVED.has(name) ? `${path.at(-1)}${name}` : name];
};

/** A declaration's shape, the same wherever the same shape is declared. */
export const shapeKey = (
  declaration: NativeDeclaration,
  byPath: ReadonlyMap<string, NativeDeclaration>
): string => {
  const typeKey = (type: NativeType): string =>
    Match.value(type).pipe(
      Match.tag("Named", ({ path }) => {
        const named = byPath.get(path.join("."));
        return named && named.path.length > 1
          ? `{${shapeKey(named, byPath)}}`
          : path.join(".");
      }),
      Match.tag("List", ({ item }) => `[${typeKey(item)}]`),
      Match.tag("Map", ({ value }) => `<${typeKey(value)}>`),
      Match.orElse(({ _tag }) => _tag)
    );
  return declaration._tag === "Enum"
    ? `enum:${[...declaration.values].sort().join("|")}`
    : `struct:${declaration.fields
        .map(
          (field) =>
            `${field.key}${field.optionalKey ? "?" : ""}${field.nullable ? "~" : ""}:${typeKey(field.type)}`
        )
        .join(",")}`;
};

/**
 * Reads the roots' schemas into declarations. A root whose schema has no
 * identifier is named by its `NativeRoot`.
 */
export const nativeModels = (
  roots: readonly [NativeRoot, ...NativeRoot[]],
  options: NativeModelOptions = {}
): NativeModels => {
  const document = SchemaRepresentation.toRepresentations(
    Arr.map(roots, (root) => root.schema)
  );
  const declarations = new Map<string, NativeDeclaration>();
  const referenceNames = Record.map(
    document.references,
    (representation, ref) =>
      annotation(
        "annotations" in representation ? representation.annotations : {},
        NATIVE_NAME
      ) ?? ref
  );

  const declare = (declaration: NativeDeclaration): NativeType => {
    declarations.set(declaration.path.join("."), declaration);
    return { _tag: "Named", path: declaration.path };
  };

  const resolve = (representation: Representation): Representation => {
    if (representation._tag === "Reference") {
      return resolve(
        document.references[representation.$ref] as Representation
      );
    }
    return representation._tag === "Suspend"
      ? resolve(representation.thunk)
      : representation;
  };

  /** A union's members, with nested unions and references opened. */
  const members = (union: SchemaRepresentation.Union): Representation[] =>
    union.types.flatMap((type) => {
      const resolved = resolve(type);
      return resolved._tag === "Union" ? members(resolved) : [type];
    });

  /** The fields of a union of objects: one struct that reads every member. */
  const mergedFields = (
    objects: readonly SchemaRepresentation.Objects[]
  ): SchemaRepresentation.PropertySignature[] =>
    pipe(
      objects,
      Arr.flatMap((member) => member.propertySignatures),
      Arr.map((property) => String(property.name)),
      Arr.dedupe,
      Arr.map((key) => {
        const found = objects.map((member) =>
          member.propertySignatures.find(
            (property) => String(property.name) === key
          )
        );
        const present = Arr.filter(found, (property) => property !== undefined);
        const first = present[0] as SchemaRepresentation.PropertySignature;
        return {
          ...first,
          type:
            present.length === 1
              ? first.type
              : ({
                  _tag: "Union",
                  types: present.map((property) => property.type),
                  checks: [],
                  annotations: annotationsOf(first.type),
                } as SchemaRepresentation.Union),
          isOptional:
            found.length !== present.length ||
            present.some((property) => property.isOptional),
        };
      })
    );

  const struct = (
    path: readonly string[],
    properties: readonly SchemaRepresentation.PropertySignature[],
    doc: string | undefined
  ): NativeType => {
    const key = path.join(".");
    if (declarations.has(key)) {
      return { _tag: "Named", path };
    }
    // Claimed first, so a type that holds itself refers back by name.
    declarations.set(key, { _tag: "Struct", path, fields: [], doc });
    const fields = properties.map((property): NativeField => {
      const name = String(property.name);
      const { type, nullable } = fieldType(
        property.type,
        nestedPath(path, name)
      );
      return {
        key: name,
        type,
        optionalKey: property.isOptional,
        nullable,
        doc: docOf(property.annotations) ?? docOf(annotationsOf(property.type)),
      };
    });
    return declare({ _tag: "Struct", path, fields, doc });
  };

  const named = (ref: string): NativeType => {
    const path = (referenceNames[ref] as string).split(".");
    return declarations.has(path.join("."))
      ? { _tag: "Named", path }
      : toType(document.references[ref] as Representation, path);
  };

  const fieldType = (
    representation: Representation,
    path: readonly string[]
  ): { type: NativeType; nullable: boolean } => {
    const resolved = resolve(representation);
    if (resolved._tag === "Union" && representation._tag !== "Reference") {
      const all = members(resolved);
      const present = all.filter((type) => !isNull(resolve(type)));
      if (present.length < all.length && present.length > 0) {
        const inner =
          present.length === 1
            ? (present[0] as Representation)
            : ({ ...resolved, types: present } as Representation);
        return { type: toType(inner, path), nullable: true };
      }
    }
    if (isNull(resolved)) {
      return { type: Primitive.Json, nullable: true };
    }
    return { type: toType(representation, path), nullable: false };
  };

  const toType = (
    representation: Representation,
    path: readonly string[]
  ): NativeType =>
    Match.value(representation).pipe(
      Match.tagsExhaustive({
        Reference: (reference) => named(reference.$ref),
        Suspend: (suspend) => toType(suspend.thunk, path),
        Declaration: () => Primitive.Json,
        Null: () => Primitive.Json,
        Undefined: () => Primitive.Json,
        Void: () => Primitive.Json,
        Never: () => Primitive.Json,
        Unknown: () => Primitive.Json,
        Any: () => Primitive.Json,
        ObjectKeyword: () => Primitive.Json,
        UniqueSymbol: () => Primitive.String,
        Symbol: () => Primitive.String,
        BigInt: () => Primitive.String,
        TemplateLiteral: () => Primitive.String,
        String: () => Primitive.String,
        Number: (number) => (isInt(number) ? Primitive.Int : Primitive.Double),
        Boolean: () => Primitive.Bool,
        Literal: (literal) => literalType(literal.literal),
        Enum: (enums) =>
          enums.enums.every(([, value]) => typeof value === "string")
            ? declare({
                _tag: "Enum",
                path: renamed(path, enums.annotations),
                values: enums.enums.map(([, value]) => String(value)),
                doc: docOf(enums.annotations),
              })
            : Primitive.Double,
        Arrays: (arrays) => {
          const item = arrays.rest[0] ?? arrays.elements[0]?.type;
          return {
            _tag: "List" as const,
            item: item ? toType(item, itemPath(path)) : Primitive.Json,
          };
        },
        Objects: (objects) => {
          if (objects.propertySignatures.length > 0) {
            return struct(
              renamed(path, objects.annotations),
              objects.propertySignatures,
              docOf(objects.annotations)
            );
          }
          const value = objects.indexSignatures[0]?.type;
          const open =
            !value ||
            ["Unknown", "Any", "Declaration"].includes(resolve(value)._tag);
          return open
            ? Primitive.Json
            : { _tag: "Map" as const, value: toType(value, itemPath(path)) };
        },
        Union: (union) => {
          const all = members(union)
            .map(resolve)
            .filter((member) => !isNull(member));
          if (all.every((member) => member._tag === "Literal")) {
            const literals = all.map(
              (member) => (member as SchemaRepresentation.Literal).literal
            );
            return literals.every((literal) => typeof literal === "string")
              ? declare({
                  _tag: "Enum",
                  path: renamed(path, union.annotations),
                  values: Arr.dedupe(literals as string[]),
                  doc: docOf(union.annotations),
                })
              : literalType(literals[0] as SchemaAST.LiteralValue);
          }
          if (all.every((member) => member._tag === "Objects")) {
            const objects = all as SchemaRepresentation.Objects[];
            return objects.some(
              (member) => member.propertySignatures.length > 0
            )
              ? struct(
                  renamed(path, union.annotations),
                  mergedFields(objects),
                  docOf(union.annotations)
                )
              : Primitive.Json;
          }
          const primitives = Arr.dedupe(all.map((member) => member._tag));
          return primitives.length === 1 &&
            ["String", "Number", "Boolean"].includes(primitives[0] as string)
            ? toType(all[0] as Representation, path)
            : Primitive.Json;
        },
      })
    );

  const declaredRoots = roots.map((root, index) => {
    const representation = document.representations[index] as Representation;
    return {
      name: root.name,
      type:
        representation._tag === "Reference"
          ? named(representation.$ref)
          : toType(representation, [root.name]),
    };
  });

  return shareShapes(
    { declarations: [...declarations.values()], roots: declaredRoots },
    options.sharedNames ?? {}
  );
};

const renamed = (path: readonly string[], annotations: unknown) =>
  Option.match(Option.fromNullishOr(annotation(annotations, NATIVE_NAME)), {
    onNone: () => path,
    onSome: (name) => name.split("."),
  });

/**
 * Moves each shape declared in more than one place to one top-level type
 * (or to the top-level type it matches), and points every field at it.
 */
const shareShapes = (
  models: NativeModels,
  sharedNames: Readonly<Record<string, string>>
): NativeModels => {
  const byPath = new Map(
    models.declarations.map((declaration) => [
      declaration.path.join("."),
      declaration,
    ])
  );
  const keyOf = (declaration: NativeDeclaration) =>
    shapeKey(declaration, byPath);
  const sorted = pipe(
    models.declarations,
    Arr.sort(
      Order.mapInput(Order.String, (declaration: NativeDeclaration) =>
        declaration.path.join(".")
      )
    )
  );
  const topLevel = sorted.filter(
    (declaration) => declaration.path.length === 1
  );
  const topLevelByKey = HashMap.fromIterable(
    topLevel.map(
      (declaration) => [keyOf(declaration), declaration.path] as const
    )
  );
  const groups = pipe(
    sorted.filter((declaration) => declaration.path.length > 1),
    Arr.groupBy(keyOf)
  );

  // Each shared shape's new home: the top-level type it matches, or a name
  // of its own, from its last path segment outward until no other takes it.
  const homes = new Map<string, readonly string[]>();
  const taken = new Set(topLevel.map((declaration) => declaration.path[0]));
  const pending: { key: string; path: readonly string[]; depth: number }[] = [];
  for (const [key, group] of Object.entries(groups)) {
    const first = group[0] as NativeDeclaration;
    const match = HashMap.get(topLevelByKey, key);
    if (Option.isSome(match)) {
      homes.set(key, match.value);
    } else if (sharedNames[key]) {
      homes.set(key, [sharedNames[key]]);
      taken.add(sharedNames[key]);
    } else if (group.length > 1) {
      pending.push({ key, path: first.path, depth: 1 });
    }
  }
  const candidate = ({ path, depth }: (typeof pending)[number]) =>
    path.slice(-depth).join("");
  while (pending.length > 0) {
    const counts = Arr.groupBy(pending, candidate);
    const next: typeof pending = [];
    for (const [name, wanting] of Object.entries(counts)) {
      const wanted = sharedNames[name] ?? name;
      if (wanting.length === 1 && !taken.has(wanted) && !RESERVED.has(wanted)) {
        homes.set((wanting[0] as (typeof pending)[number]).key, [wanted]);
        taken.add(wanted);
      } else {
        for (const entry of wanting) {
          next.push(
            entry.depth < entry.path.length
              ? { ...entry, depth: entry.depth + 1 }
              : { ...entry, path: [...entry.path, "Shared"], depth: 1 }
          );
        }
      }
    }
    pending.splice(0, pending.length, ...next);
  }

  // A declaration's new path: its shape's home, or its old path under its
  // parent's new path.
  const moved = new Map<string, readonly string[]>();
  const newPath = (path: readonly string[]): readonly string[] => {
    const key = path.join(".");
    const cached = moved.get(key);
    if (cached) {
      return cached;
    }
    const declaration = byPath.get(key);
    const home =
      declaration && path.length > 1
        ? homes.get(keyOf(declaration))
        : undefined;
    const result =
      home ??
      (path.length > 1
        ? [...newPath(path.slice(0, -1)), path.at(-1) as string]
        : path);
    moved.set(key, result);
    return result;
  };
  const retype = (type: NativeType): NativeType =>
    Match.value(type).pipe(
      Match.tag("Named", ({ path }) => ({
        _tag: "Named" as const,
        path: newPath(path),
      })),
      Match.tag("List", ({ item }) => ({
        _tag: "List" as const,
        item: retype(item),
      })),
      Match.tag("Map", ({ value }) => ({
        _tag: "Map" as const,
        value: retype(value),
      })),
      Match.orElse((other) => other)
    );

  const declarations = new Map<string, NativeDeclaration>();
  for (const declaration of sorted) {
    const path = newPath(declaration.path);
    const key = path.join(".");
    if (declarations.has(key)) {
      continue;
    }
    declarations.set(
      key,
      declaration._tag === "Enum"
        ? { ...declaration, path }
        : {
            ...declaration,
            path,
            fields: declaration.fields.map((field) => ({
              ...field,
              type: retype(field.type),
            })),
          }
    );
  }
  return {
    declarations: pipe(
      [...declarations.values()],
      Arr.sort(
        Order.mapInput(Order.String, (declaration: NativeDeclaration) =>
          declaration.path.join(".")
        )
      )
    ),
    roots: models.roots.map((root) => ({ ...root, type: retype(root.type) })),
  };
};
