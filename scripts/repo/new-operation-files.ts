// What `bun run new:operation` writes: one public API operation in every file
// that names it, so none is forgotten. Each edit finds its place by the
// table it adds to; new-operation.test.ts fails when one of those moves.
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiMethod,
} from "@teak/api/contract";

export interface NewOperation {
  readonly area: Area;
  /** Only Teak's own apps call it: no MCP tool, SDK method or CLI command. */
  readonly forApps: boolean;
  readonly id: string;
  readonly method: PublicApiMethod;
  readonly path: string;
  /** The SDK's name for it, as `tags.merge`. */
  readonly sdk: string;
  readonly takesBody: boolean;
}

interface AreaFiles {
  /** The area's OpenAPI entries: file and table. */
  readonly openapi: readonly [file: string, table: string];
  readonly reads: readonly [file: string, table: string];
  readonly writes: readonly [file: string, table: string];
}

const BACKEND = "apps/backend/src/backend";
const API = "packages/api/src";
const SDK = "packages/sdk/src";

export const AREAS = {
  account: {
    openapi: ["account", "accountOperations"],
    reads: ["account/v1Reads", "ACCOUNT_V1_READS"],
    writes: ["account/v1Writes", "ACCOUNT_V1_WRITES"],
  },
  cards: {
    openapi: ["cards", "cardOperations"],
    reads: ["cards/v1/helperReads", "CARD_HELPER_V1_READS"],
    writes: ["cards/v1/helperWrites", "CARD_HELPER_V1_WRITES"],
  },
  folders: {
    openapi: ["folders", "folderOperations"],
    reads: ["folders/v1Reads", "FOLDER_V1_READS"],
    writes: ["folders/v1Writes", "FOLDER_V1_WRITES"],
  },
  highlights: {
    openapi: ["highlights", "highlightOperations"],
    reads: ["highlights/v1Reads", "HIGHLIGHT_V1_READS"],
    writes: ["highlights/v1Writes", "HIGHLIGHT_V1_WRITES"],
  },
  tags: {
    openapi: ["tags", "tagOperations"],
    reads: ["tags/v1Reads", "TAG_V1_READS"],
    writes: ["tags/v1Writes", "TAG_V1_WRITES"],
  },
} as const satisfies Record<string, AreaFiles>;

export type Area = keyof typeof AREAS;

const missing = (file: string, what: string) =>
  new Error(
    `${file} has no ${what}. If it moved, update scripts/repo/new-operation-files.ts.`
  );

/** `text` with `added` put before the first `end` that follows `start`. */
const addBefore = (
  file: string,
  text: string,
  start: string,
  end: string,
  added: string
) => {
  const from = text.indexOf(start);
  const at = from < 0 ? -1 : text.indexOf(end, from + start.length);
  if (at < 0) {
    throw missing(file, `\`${start.trim()}\``);
  }
  return `${text.slice(0, at)}${added}${text.slice(at)}`;
};

/** Imports `name` from `from`, beside what the file imports from there. */
const importing = (text: string, name: string, from: string) => {
  if (new RegExp(`import[^;]*\\b${name}\\b[^;]*from`).test(text)) {
    return text;
  }
  const named = new RegExp(`^import \\{([^}]*)\\} from "${from}";`, "m");
  return named.test(text)
    ? text.replace(named, `import { ${name}, $1 } from "${from}";`)
    : text.replace(/^import /m, `import { ${name} } from "${from}";\nimport `);
};

const pathParams = (path: string) =>
  [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name as string);

const resource = (path: string) => path.split("/").slice(0, 3).join("/");

const contractRow = ({ id, method, path }: NewOperation, text: string) => {
  const last = Object.entries(PUBLIC_API_OPERATIONS)
    .filter(([, spec]) => resource(spec.path) === resource(path))
    .at(-1)?.[0];
  const row = `  ${id}: { method: "${method}", path: "${path}" },\n`;
  const after = new RegExp(
    `^  ${last}: \\{(?: .*|\\n(?:    .*\\n)+  )\\},\\n`,
    "m"
  );
  const found = after.exec(text);
  return found
    ? `${text.slice(0, found.index + found[0].length)}${row}${text.slice(found.index + found[0].length)}`
    : addBefore(
        "contract.ts",
        text,
        "export const PUBLIC_API_OPERATIONS = {",
        "\n} as const",
        `\n${row.trimEnd()}`
      );
};

const openApiEntry = (operation: NewOperation) =>
  [
    `  ${operation.id}: {`,
    '    summary: "TODO: what it does, in a few words",',
    ...(operation.forApps ? ['    security: "session",'] : []),
    ...(operation.forApps && operation.takesBody
      ? ["    body: strictStruct({ value: Schema.String }),"]
      : []),
    "    response: Schema.Struct({ ok: Schema.Boolean }),",
    "  },\n",
  ].join("\n");

const toolEntry = ({ id, method }: NewOperation) => {
  const writes = method === "DELETE" ? "DESTRUCTIVE" : "WRITES";
  return [
    `  operationTool("${id}", {`,
    '    title: "TODO: its name",',
    '    description: "TODO: what an agent needs to know to use it",',
    ...(method === "GET" ? [] : [`    annotations: ${writes},`]),
    ...(method === "DELETE" ? ["    confirm: true,"] : []),
    '    summary: () => "TODO: what happened",',
    "  }),\n",
  ].join("\n");
};

const sdkMethod = ({ id, path, sdk, takesBody }: NewOperation) => {
  const params = pathParams(path);
  const inputs = [
    ...(params.length > 0 ? [`params: { ${params.join(", ")} }`] : []),
    ...(takesBody ? ["body: input"] : []),
  ];
  const args = [
    ...params.map((name) => `${name}: string`),
    ...(takesBody ? ["input: { value: string }"] : []),
  ];
  return `      ${sdk.split(".")[1]}: (${args.join(", ")}) =>
        call("${id}", { ${inputs.join(", ")} }, asSentBack<{ ok: boolean }>()),\n`;
};

const handler = ({ id }: NewOperation) => `
  ${id}: () => Effect.die(new Error("TODO: write ${id}")),\n`;

const testFile = ({ area, id, method, path, takesBody }: NewOperation) => {
  const params = pathParams(path);
  const helpers = area === "cards" ? "../../test" : "../test";
  const inputs = [
    ...(params.length > 0
      ? [`params: { ${params.map((name) => `${name}: "TODO"`).join(", ")} }`]
      : []),
    ...(takesBody ? ['body: { value: "TODO" }'] : []),
  ];
  return `import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { scenario, userDoc } from "${helpers}/vaultScenario";
import { asUser } from "${helpers}/writeCalls";

describe("${method} ${path}", () => {
  it.live("TODO: what it does", () =>
    Effect.gen(function* () {
      const world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      const answer = yield* asUser(world, "${id}", { ${inputs.join(", ")} });
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ ok: true });
    })
  );
});
`;
};

/**
 * Every file the operation changes, with its new text. `read` answers a
 * repo file's text now.
 */
export const newOperationFiles = (
  operation: NewOperation,
  read: (path: string) => string
): Map<string, string> => {
  const { area, forApps, id, method, sdk, takesBody } = operation;
  const files = new Map<string, string>();
  const edit = (file: string, change: (text: string) => string) =>
    files.set(file, change(files.get(file) ?? read(file)));
  const add = (file: string, start: string, end: string, added: string) =>
    edit(file, (text) => addBefore(file, text, start, end, added));

  edit(`${API}/contract.ts`, (text) => contractRow(operation, text));

  const [entries, table] = AREAS[area].openapi;
  const openapi = `${API}/openapi/${entries}.ts`;
  add(
    openapi,
    `export const ${table} = {`,
    "} satisfies ApiOperations;",
    openApiEntry(operation)
  );
  edit(openapi, (text) => {
    const withSchema = importing(text, "Schema", "effect");
    return forApps && takesBody
      ? importing(withSchema, "strictStruct", "../schema")
      : withSchema;
  });
  if (takesBody && !forApps) {
    add(
      `${API}/bodies.ts`,
      "export const PUBLIC_API_BODIES = {",
      "\n} ",
      `\n  ${id}: body({ value: filledString("value") }),`
    );
  }

  const [handlers, handlerTable] =
    AREAS[area][method === "GET" ? "reads" : "writes"];
  const handlerFile = `${BACKEND}/${handlers}.ts`;
  add(
    handlerFile,
    `export const ${handlerTable}: `,
    "\n};",
    handler(operation).trimEnd()
  );
  edit(handlerFile, (text) => importing(text, "Effect", "effect"));
  files.set(
    `${BACKEND}/${handlers.slice(0, handlers.lastIndexOf("/"))}/${id}.test.ts`,
    testFile(operation)
  );

  if (forApps) {
    return files;
  }
  add(
    `${API}/mcp/catalog.ts`,
    "export const TEAK_TOOLS = [",
    "] as const;",
    toolEntry(operation)
  );
  const [group, member] = sdk.split(".");
  add(
    `${SDK}/client.ts`,
    `\n    ${group}: {\n`,
    "\n    },",
    `\n${sdkMethod(operation).trimEnd()}`
  );
  add(
    `${SDK}/index.ts`,
    `\n    ${group}: {\n`,
    "\n    },",
    `\n      ${member}: promise(${group}.${member}),`
  );
  add(
    `${SDK}/operations.ts`,
    "export const SDK_OPERATIONS = {",
    "\n} as const",
    `\n  "${sdk}": ["${id}"],`
  );
  return files;
};
