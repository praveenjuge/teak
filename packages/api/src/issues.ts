/**
 * Turning a Schema failure into the one line the API answers with.
 */
import { Exit, Schema, SchemaAST, SchemaIssue } from "effect";

/** Every leaf issue, each with its full path. */
export const leaves = (issue: SchemaIssue.Issue): SchemaIssue.Issue[] => {
  switch (issue._tag) {
    case "Composite":
      return issue.issues.flatMap(leaves);
    case "Pointer":
      return leaves(issue.issue).map((leaf) =>
        leaf._tag === "Pointer"
          ? new SchemaIssue.Pointer([...issue.path, ...leaf.path], leaf.issue)
          : new SchemaIssue.Pointer(issue.path, leaf)
      );
    case "Filter":
      // A filter that reports problems at paths (one argument needing
      // another, say) wraps them; a plain one is a leaf with its message.
      return issue.issue._tag === "Composite" || issue.issue._tag === "Pointer"
        ? leaves(issue.issue)
        : [issue];
    default:
      return [issue];
  }
};

const formatter = SchemaIssue.makeFormatterStandardSchemaV1();

/** A leaf's own message, without its path. */
export const leafMessage = (leaf: SchemaIssue.Issue): string =>
  formatter(leaf).issues[0]?.message ?? "Invalid input";

/**
 * The first problem, as `` `path`: message ``: a key the schema doesn't
 * take is "Unrecognized key", a missing one "Required".
 */
export const explainFirstIssue = (issue: SchemaIssue.Issue): string => {
  const [first] = leaves(issue);
  if (!first) {
    return "Invalid input";
  }
  const path =
    first._tag === "Pointer" && first.path.length > 0
      ? `\`${first.path.join(".")}\`: `
      : "";
  const inner = first._tag === "Pointer" ? first.issue : first;
  if (inner._tag === "UnexpectedKey") {
    return `${path}Unrecognized key`;
  }
  if (inner._tag === "MissingKey") {
    return `${path}Required`;
  }
  return `${path}${leafMessage(first)}`;
};

/**
 * How the vault reads a JSON body before judging it, as its schema's
 * `bodyReading` annotation says: on the body, `excess: "ignore"` drops keys
 * it doesn't declare (otherwise they are refused); on a field, `null:
 * "absent"` reads a `null` as the field left out, and `trim` trims text.
 */
export interface BodyReading {
  readonly excess?: "ignore";
  readonly null?: "absent";
  readonly trim?: boolean;
}

const readingOf = (ast: SchemaAST.AST): BodyReading =>
  SchemaAST.resolveAt<BodyReading>("bodyReading")(ast) ?? {};

/** A schema's `refusal`: the one sentence the vault refuses it with. */
const refusalOf = (ast: SchemaAST.AST): string | undefined => {
  // Annotated after the schema's checks it sits on the last one; before
  // them, on the schema itself.
  const refusal =
    SchemaAST.resolveAt<unknown>("refusal")(ast) ?? ast.annotations?.refusal;
  return typeof refusal === "string" ? refusal : undefined;
};

const fieldsOf = (ast: SchemaAST.AST): Record<string, SchemaAST.AST> => {
  const encoded = SchemaAST.toType(ast);
  return encoded._tag === "Objects"
    ? Object.fromEntries(
        encoded.propertySignatures.map((field) => [
          String(field.name),
          field.type,
        ])
      )
    : {};
};

/** The body as the vault reads it, before it is judged. */
const readBody = (ast: SchemaAST.AST, value: unknown): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const fields = fieldsOf(ast);
  const ignoreExcess = readingOf(ast).excess === "ignore";
  const read: [string, unknown][] = [];
  for (const [key, field] of Object.entries(value)) {
    const schema = fields[key];
    if (field === undefined || (!schema && ignoreExcess)) {
      continue;
    }
    const reading = schema ? readingOf(schema) : {};
    if (field === null && reading.null === "absent") {
      continue;
    }
    read.push([
      key,
      reading.trim && typeof field === "string" ? field.trim() : field,
    ]);
  }
  return Object.fromEntries(read);
};

/**
 * A filter that names its own problem, by the message its predicate
 * returns or the one it is annotated with: that message is the answer.
 */
const ownMessage = (leaf: SchemaIssue.Issue): string | undefined => {
  const inner = leaf._tag === "Pointer" ? leaf.issue : leaf;
  if (inner._tag !== "Filter") {
    return;
  }
  const failure = inner.issue;
  if (
    failure._tag === "InvalidValue" &&
    typeof failure.annotations?.message === "string"
  ) {
    return failure.annotations.message;
  }
  const annotated = inner.filter.annotations?.message;
  return typeof annotated === "string" ? annotated : undefined;
};

/**
 * The first problem in the vault's words: a filter's own message, the
 * body's `unknownKey` (with `{key}`) for a key it doesn't take, else the
 * `refusal` annotation of the field it is under (or of the body, for the
 * body as a whole), else `` `path`: message ``.
 */
const explainBodyIssue = (
  ast: SchemaAST.AST,
  issue: SchemaIssue.Issue
): string => {
  const [first] = leaves(issue);
  if (!first) {
    return "Invalid input";
  }
  const own = ownMessage(first);
  if (own !== undefined) {
    return own;
  }
  const inner = first._tag === "Pointer" ? first.issue : first;
  const unknownKey = SchemaAST.resolveAt<unknown>("unknownKey")(ast);
  if (
    inner._tag === "UnexpectedKey" &&
    first._tag === "Pointer" &&
    typeof unknownKey === "string"
  ) {
    return unknownKey.replace("{key}", String(first.path[0]));
  }
  const path = first._tag === "Pointer" ? first.path : [];
  const field =
    path.length > 0 ? fieldsOf(ast)[String(path[0])] : (ast as SchemaAST.AST);
  const refusal = field ? refusalOf(field) : undefined;
  return refusal ?? explainFirstIssue(issue);
};

/**
 * Decodes a request (a body, or a query read as an object) against a
 * strict schema: keys it doesn't declare are refused, unless its
 * `bodyReading` says otherwise.
 */
export const decodeRequest = <A>(
  schema: Schema.Decoder<A>,
  value: unknown
): { value: A } | { error: string } => {
  const decoded = Schema.decodeUnknownExit(schema)(
    readBody(schema.ast, value),
    { onExcessProperty: "error" }
  );
  if (Exit.isSuccess(decoded)) {
    return { value: decoded.value };
  }
  const failure = Exit.findErrorOption(decoded);
  return {
    error:
      failure._tag === "Some"
        ? explainBodyIssue(schema.ast, failure.value.issue)
        : "Invalid input",
  };
};
