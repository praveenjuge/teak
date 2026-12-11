/**
 * Turning a Schema failure into the one line the API answers with.
 */
import { Exit, Schema, SchemaIssue } from "effect";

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

/** An object's fields set to `undefined` count as left out. */
const definedFields = (value: unknown): unknown =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).filter(([, field]) => field !== undefined)
      )
    : value;

/**
 * Decodes a request (a body, or a query read as an object) against a
 * strict schema: keys it doesn't declare are refused.
 */
export const decodeRequest = <A>(
  schema: Schema.Decoder<A>,
  value: unknown
): { value: A } | { error: string } => {
  const decoded = Schema.decodeUnknownExit(schema)(definedFields(value), {
    onExcessProperty: "error",
  });
  if (Exit.isSuccess(decoded)) {
    return { value: decoded.value };
  }
  const failure = Exit.findErrorOption(decoded);
  return {
    error:
      failure._tag === "Some"
        ? explainFirstIssue(failure.value.issue)
        : "Invalid input",
  };
};
