import { parseAst, type Plugin } from "vite";

/**
 * The API's response schemas carry the sentences of its public documentation.
 * The browser only checks answers with them, so its build leaves the
 * sentences out (~6 KB gz of the first load). Descriptions a browser agent
 * reads stay: those are in packages/api/src/mcp and bodies.ts.
 */
const SCHEMAS = /[\\/]packages[\\/]api[\\/]src[\\/]schemas[\\/]\w+\.ts$/;

interface Node {
  end: number;
  start: number;
  type: string;
  [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof (value as Node | null)?.type === "string";

const isDescription = (node: Node) => {
  const { key, value } = node as { key?: Node; value?: Node };
  return (
    node.type === "Property" &&
    key?.type === "Identifier" &&
    key.name === "description" &&
    (value?.type === "TemplateLiteral" ||
      (value?.type === "Literal" && typeof value.value === "string"))
  );
};

/** Blanks every `description: "..."`, so each line stays where it was. */
export const stripDescriptions = (code: string): string => {
  const found: Node[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (isNode(value)) {
      if (isDescription(value)) {
        found.push(value);
      } else {
        Object.values(value).forEach(visit);
      }
    }
  };
  visit(parseAst(code, { lang: "ts" }));
  return found.reduceRight((left, { end, start }) => {
    const comma = /^\s*,/.exec(left.slice(end))?.[0].length ?? 0;
    const blank = left.slice(start, end + comma).replace(/[^\n]/g, " ");
    return left.slice(0, start) + blank + left.slice(end + comma);
  }, code);
};

export function stripApiDocsPlugin(): Plugin {
  return {
    name: "teak:strip-api-docs",
    apply: "build",
    enforce: "pre",
    applyToEnvironment: ({ name }) => name === "client",
    transform(code, id) {
      return SCHEMAS.test(id)
        ? { code: stripDescriptions(code), map: null }
        : null;
    },
  };
}
