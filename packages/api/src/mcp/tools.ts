/**
 * Runs one of Teak's MCP tools: checks its arguments against the catalog's
 * schema, calls the public API operation it maps to through the executor
 * the server passes, and words the answer as an MCP tool result. The
 * backend's MCP server (`apps/core-worker/src/backend/mcp`) runs every tool
 * through it.
 */
import type { PublicApiOperationCall } from "@teak/shared/publicApiContract";
import { Exit, Schema, type SchemaAST, type SchemaIssue } from "effect";
import { leafMessage, leaves } from "../issues";
import {
  findTeakTool,
  type JsonObject,
  type TeakTool,
  toObjectPayload,
} from "./catalog";

/** Runs one public API operation for a tool, as the authorized caller. */
export type PublicApiToolExecutor = (
  call: PublicApiOperationCall
) => Promise<Response>;

export interface JsonRpcRequest {
  id?: null | number | string;
  jsonrpc?: string;
  method?: string;
  params?: unknown;
}

export interface McpToolResult {
  content: Array<{ text: string; type: "text" }>;
  isError?: boolean;
  structuredContent?: JsonObject;
}

const createTextContent = (text: string): McpToolResult["content"] => [
  { type: "text", text },
];

const parseResponsePayload = async (response: Response): Promise<unknown> => {
  if (response.status === 204) {
    return null;
  }

  const text = await response.text();
  if (!text.trim()) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text };
  }
};

/**
 * The summary, then the result as JSON. Hosts that render the card view (MCP
 * Apps) hand `structuredContent` to the view and only `content` to the model,
 * so the JSON is how the model sees card IDs and fields there.
 */
const successResult = (
  structuredContent: JsonObject,
  summary: string
): McpToolResult => ({
  structuredContent,
  content: [
    ...createTextContent(summary),
    ...createTextContent(JSON.stringify(structuredContent)),
  ],
});

const errorResult = (status: number, payload: unknown): McpToolResult => {
  const objectPayload = toObjectPayload(payload);
  const code =
    typeof objectPayload.code === "string"
      ? objectPayload.code
      : "INTERNAL_ERROR";
  const error =
    typeof objectPayload.error === "string"
      ? objectPayload.error
      : `Request failed with status ${status}`;

  return {
    isError: true,
    structuredContent: {
      ...objectPayload,
      status,
      code,
      error,
    },
    content: createTextContent(`${code}: ${error}`),
  };
};

const MAX_REPORTED_ISSUES = 3;

const acceptedFields = (schema: Schema.Top): string[] =>
  "fields" in schema && schema.fields && typeof schema.fields === "object"
    ? Object.keys(schema.fields)
    : [];

/** What an argument should have been, by the schema node it failed. */
const expectedOf = (ast: SchemaAST.AST): string | undefined => {
  switch (ast._tag) {
    case "Arrays":
      return "a list";
    case "Boolean":
      return "true or false";
    case "Number":
      return "a number";
    case "Objects":
      return "an object";
    case "String":
      return "a string";
    default:
      return;
  }
};

/**
 * Says what is wrong with one argument in words an agent can act on:
 * `cardId` is required, `limit` must be a number. A message that already
 * names its argument is kept as it is, so the name isn't said twice.
 */
const describeLeaf = (leaf: SchemaIssue.Issue): string => {
  const path = leaf._tag === "Pointer" ? leaf.path.map(String).join(".") : "";
  const inner = leaf._tag === "Pointer" ? leaf.issue : leaf;
  const message = leafMessage(inner);
  if (!path) {
    return message;
  }
  const name = `\`${path}\``;
  if (inner._tag === "MissingKey") {
    return `${name} is required`;
  }
  if (message.includes(name)) {
    return message;
  }
  if (inner._tag === "InvalidType") {
    const expected = expectedOf(inner.ast);
    if (expected) {
      return `${name} must be ${expected}`;
    }
  }
  return message.startsWith("must ") || message.startsWith("can't ")
    ? `${name} ${message}`
    : `${name}: ${message}`;
};

/**
 * Names the argument each problem is in, so `get_card {}` says `cardId` is
 * required instead of only "expected string", and an unknown argument (say
 * `query` on a tool that takes `q`) lists the ones the tool takes.
 */
export const describeToolIssue = (
  issue: SchemaIssue.Issue,
  accepted: readonly string[] = []
): string => {
  const all = leaves(issue);
  if (all.length === 0) {
    return "Invalid input";
  }
  const unknown = all.flatMap((leaf) =>
    leaf._tag === "Pointer" && leaf.issue._tag === "UnexpectedKey"
      ? [String(leaf.path.at(-1))]
      : []
  );
  const others = all.filter(
    (leaf) => !(leaf._tag === "Pointer" && leaf.issue._tag === "UnexpectedKey")
  );
  const described = [
    ...(unknown.length > 0
      ? [
          `Unknown argument${unknown.length === 1 ? "" : "s"} ${unknown.map((key) => `\`${key}\``).join(", ")}${
            accepted.length > 0
              ? `; this tool takes ${accepted.map((key) => `\`${key}\``).join(", ")}`
              : ""
          }`,
        ]
      : []),
    ...others.map(describeLeaf),
  ];
  const shown = described.slice(0, MAX_REPORTED_ISSUES);
  const more = described.length - shown.length;
  return more > 0 ? `${shown.join("; ")} (and ${more} more)` : shown.join("; ");
};

/**
 * A tool's arguments decoded against its schema, refusing any it doesn't
 * declare; or why they were refused.
 */
export const parseToolInput = <Input>(
  tool: TeakTool<Input>,
  input: unknown
): { ok: true; value: Input } | { ok: false; error: string } => {
  const decoded = Schema.decodeUnknownExit(tool.schema)(input, {
    errors: "all",
    onExcessProperty: "error",
  });
  if (Exit.isSuccess(decoded)) {
    return { ok: true, value: decoded.value };
  }
  const failure = Exit.findErrorOption(decoded);
  return {
    ok: false,
    error:
      failure._tag === "Some"
        ? describeToolIssue(
            failure.value.issue,
            acceptedFields(tool.schema as unknown as Schema.Top)
          )
        : "Invalid input",
  };
};

const validationError = (message: string): McpToolResult =>
  errorResult(400, {
    code: "INVALID_INPUT",
    error: message,
  });

const executeToolCall = async (
  call: PublicApiOperationCall,
  executor: PublicApiToolExecutor
): Promise<
  { ok: true; payload: JsonObject } | { ok: false; result: McpToolResult }
> => {
  const response = await executor(call);
  const payload = await parseResponsePayload(response);
  if (!response.ok) {
    return {
      ok: false,
      result: errorResult(response.status, payload),
    };
  }

  return {
    ok: true,
    payload: toObjectPayload(payload),
  };
};

const runTool = async (
  tool: TeakTool<unknown>,
  input: unknown,
  executor: PublicApiToolExecutor
): Promise<McpToolResult> => {
  const parsed = parseToolInput(tool, input);
  if (!parsed.ok) {
    return validationError(parsed.error);
  }
  const result = await executeToolCall(tool.call(parsed.value), executor);
  if (!result.ok) {
    return result.result;
  }
  const payload =
    tool.transform?.(result.payload, parsed.value) ?? result.payload;
  const toolResult = successResult(
    payload,
    tool.summary(payload, parsed.value)
  );
  return tool.isError?.(payload)
    ? { ...toolResult, isError: true }
    : toolResult;
};

export const isTeakV1Tool = (name: string): boolean =>
  findTeakTool(name) !== undefined;

/** Runs a tool by name; an unknown name answers a 404 tool error. */
export const runTeakV1Tool = async (
  name: string,
  input: unknown,
  executor: PublicApiToolExecutor
): Promise<McpToolResult> => {
  const tool = findTeakTool(name);
  if (!tool) {
    return errorResult(404, {
      code: "NOT_FOUND",
      error: `Unknown tool: ${name}`,
    });
  }
  return await runTool(tool, input, executor);
};

/** How a finished call reads in `mcp_tool_called`. */
export const mcpToolOutcome = (
  result: McpToolResult
): { outcome: "ok" | "error" | "unauthorized"; status?: number } => {
  if (!result.isError) {
    return { outcome: "ok" };
  }
  const structured = result.structuredContent as
    | { status?: unknown }
    | undefined;
  const status =
    typeof structured?.status === "number" ? structured.status : undefined;
  return { outcome: status === 401 ? "unauthorized" : "error", status };
};
