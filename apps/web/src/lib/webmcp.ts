import type { PublicApiOperationCall } from "@teak/api/contract";
import {
  findTeakTool,
  type TeakTool,
  type TeakToolName,
  toObjectPayload,
  toolInputSchema,
} from "@teak/api/mcp/catalog";
import { parseToolInput } from "@teak/api/mcp/tools";
import { Data, Effect, Result } from "effect";
import { heard } from "@/lib/scoped";

/**
 * Minimal structural view of the WebMCP `ModelContext` API surface Teak uses.
 * The spec is a W3C draft and the DOM lib does not type it yet, so Teak types
 * only the members it touches: https://webmachinelearning.github.io/webmcp/
 */
export interface WebMcpToolInputSchema {
  additionalProperties: false;
  properties: Record<string, unknown>;
  required?: string[];
  type: "object";
}

/**
 * Spec `ToolAnnotations` hints. Agents use them to decide when a tool is safe
 * to call unprompted; every hint defaults to false when omitted.
 */
export interface WebMcpToolAnnotations {
  consequentialHint?: boolean;
  debugging?: boolean;
  readOnlyHint?: boolean;
  untrustedContentHint?: boolean;
}

export interface WebMcpToolDefinition {
  annotations?: WebMcpToolAnnotations;
  description: string;
  execute: (
    input: unknown,
    options: { signal: AbortSignal }
  ) => Promise<unknown>;
  inputSchema: WebMcpToolInputSchema;
  name: string;
  title: string;
}

export interface WebMcpModelContext {
  addEventListener?: (type: string, listener: () => void) => void;
  getTools?: () => Promise<{ name: string; description?: string }[]>;
  registerTool: (
    tool: WebMcpToolDefinition,
    options?: { signal?: AbortSignal }
  ) => Promise<void>;
  removeEventListener?: (type: string, listener: () => void) => void;
}

/** Tool lifecycle events Teak observes (spec section 4.4). */
export const WEBMCP_TOOL_EVENT_TYPES = [
  "toolchange",
  "toolactivated",
  "toolcancel",
] as const;

export type WebMcpToolEventType = (typeof WEBMCP_TOOL_EVENT_TYPES)[number];

export const subscribeWebMcpToolEvents = (
  modelContext: WebMcpModelContext,
  onEvent: (type: WebMcpToolEventType) => void
): (() => void) => {
  const addListener = modelContext.addEventListener?.bind(modelContext);
  const removeListener = modelContext.removeEventListener?.bind(modelContext);
  if (!(addListener && removeListener)) {
    return () => undefined;
  }
  const entries = WEBMCP_TOOL_EVENT_TYPES.map((type) => {
    const listener = (): void => onEvent(type);
    addListener(type, listener);
    return { listener, type };
  });
  return () => {
    for (const { listener, type } of entries) {
      removeListener(type, listener);
    }
  };
};

/**
 * The MCP catalog's tools the page offers, in the order it registers them.
 * Each keeps the catalog's name, title, description, input schema and
 * read-only hint, and calls the same `/v1` operation the remote MCP server
 * does, through the web app's own transport.
 */
export const WEBMCP_CATALOG_TOOL_NAMES = [
  "teak_v1_search_cards",
  "teak_v1_get_card",
  "teak_v1_list_cards",
  "teak_v1_create_card",
  "teak_v1_set_card_favorite",
  "teak_v1_set_card_pinned",
] as const satisfies readonly TeakToolName[];

export const WEBMCP_TAGS_TOOL_NAME = "teak_update_tags";

export const WEBMCP_TOOL_NAMES = [
  ...WEBMCP_CATALOG_TOOL_NAMES,
  WEBMCP_TAGS_TOOL_NAME,
] as const;

// Tool descriptions are a prompt-injection surface (spec section 6.3.1), so
// they stay static strings and never interpolate user data.
const TAGS_TOOL_DESCRIPTION =
  "Add or remove tags on one Teak card for the signed-in user. Tags match ignoring case; tags not mentioned are kept. Returns the updated tag list.";

const TAGS_INPUT_SCHEMA: WebMcpToolInputSchema = {
  type: "object",
  properties: {
    cardId: { type: "string", minLength: 1, description: "The Teak card ID." },
    add: {
      type: "array",
      items: { type: "string" },
      description: "Tags to add. At least one of add or remove is required.",
    },
    remove: {
      type: "array",
      items: { type: "string" },
      description: "Tags to remove, matched exactly.",
    },
  },
  required: ["cardId"],
  additionalProperties: false,
};

const cancelled = (toolName: string) =>
  new DOMException(`${toolName}: tool execution was cancelled`, "AbortError");

/** Fails with `cancelled` once `signal` aborts. */
const abortedBy = (toolName: string, signal: AbortSignal) =>
  Effect.andThen(heard(signal, "abort"), Effect.fail(cancelled(toolName)));

/**
 * Runs one tool call for the page's `execute`, which answers a Promise: it
 * refuses to start once `signal` has aborted, and a read stops waiting (and
 * is interrupted) when it aborts.
 */
const runTool = <A>(
  toolName: string,
  signal: AbortSignal,
  work: Effect.Effect<A, unknown>
): Promise<A> =>
  Effect.runPromise(
    Effect.suspend(() =>
      signal.aborted ? Effect.fail(cancelled(toolName)) : work
    )
  );

/** `work`, stopped by `signal`. */
const withAbort = <A>(
  toolName: string,
  signal: AbortSignal,
  work: Effect.Effect<A, unknown>
): Effect.Effect<A, unknown> =>
  Effect.raceFirst(work, abortedBy(toolName, signal));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const cleanTags = (tags: string[]): string[] =>
  tags.map((tag) => tag.trim()).filter(Boolean);

export interface WebMcpTagsArgs {
  add: string[];
  cardId: string;
  remove: string[];
}

/** Why a tool call can't run; its message goes to the agent that made it. */
export class ToolCallRefused extends Data.TaggedError("ToolCallRefused")<{
  readonly message: string;
}> {}

class ToolNotInCatalog extends Data.TaggedError("ToolNotInCatalog")<{
  readonly name: TeakToolName;
}> {
  override get message() {
    return `${this.name} is not in the MCP catalog`;
  }
}

/** The page's browser wouldn't take a tool. */
export class ToolNotRegistered extends Data.TaggedError("ToolNotRegistered")<{
  readonly cause: unknown;
}> {}

const refuse = (toolName: string, problem: string) =>
  Result.fail(new ToolCallRefused({ message: `${toolName}: ${problem}` }));

export const checkTagsToolInput = (
  input: unknown
): Result.Result<WebMcpTagsArgs, ToolCallRefused> => {
  const refused = (problem: string) => refuse(WEBMCP_TAGS_TOOL_NAME, problem);
  if (!isRecord(input)) {
    return refused("input must be an object");
  }
  const { cardId, add = [], remove = [] } = input;
  if (!(typeof cardId === "string" && cardId.trim())) {
    return refused('"cardId" must be a non-empty string');
  }
  if (!isStringList(add)) {
    return refused('"add" must be an array of strings');
  }
  if (!isStringList(remove)) {
    return refused('"remove" must be an array of strings');
  }
  const cleanAdd = cleanTags(add);
  const cleanRemove = cleanTags(remove);
  if (cleanAdd.length === 0 && cleanRemove.length === 0) {
    return refused('at least one of "add" or "remove" must be non-empty');
  }
  const removing = new Set(cleanRemove.map((tag) => tag.toLowerCase()));
  const overlap = cleanAdd.filter((tag) => removing.has(tag.toLowerCase()));
  if (overlap.length > 0) {
    return refused(`cannot both add and remove ${overlap.join(", ")}`);
  }
  return Result.succeed({
    add: cleanAdd,
    cardId: cardId.trim(),
    remove: cleanRemove,
  });
};

export interface WebMcpDeps {
  editCardTags: (args: {
    action: "addTags" | "removeTags";
    cardId: string;
    tags: string[];
  }) => Effect.Effect<{ failedIds: string[] }, unknown>;
  read: (call: PublicApiOperationCall) => Effect.Effect<unknown, unknown>;
  write: (call: PublicApiOperationCall) => Effect.Effect<unknown, unknown>;
}

export interface RegisterWebMcpToolsOptions {
  logger?: (message: string) => void;
  signal?: AbortSignal;
}

const defaultLogger = (message: string): void => {
  if (process.env.NODE_ENV !== "production") {
    console.info(message);
  }
};

const catalogTool = (
  name: TeakToolName
): Effect.Effect<TeakTool<unknown>, ToolNotInCatalog> => {
  const tool = findTeakTool(name);
  return tool
    ? Effect.succeed(tool)
    : Effect.fail(new ToolNotInCatalog({ name }));
};

/**
 * Card content and notes are user-generated, so read tools mark their output
 * untrusted per the Chrome secure-tools guidance; writes are consequential.
 */
const webMcpAnnotations = (readOnly: boolean): WebMcpToolAnnotations =>
  readOnly
    ? { readOnlyHint: true, untrustedContentHint: true }
    : { consequentialHint: true };

const fromCatalog = (
  tool: TeakTool<unknown>,
  deps: WebMcpDeps
): WebMcpToolDefinition => {
  const { name } = tool;
  const readOnly: boolean = tool.annotations.readOnlyHint;
  return {
    name,
    title: tool.title,
    description: tool.description,
    inputSchema: toolInputSchema(
      tool.schema
    ) as unknown as WebMcpToolInputSchema,
    annotations: webMcpAnnotations(readOnly),
    execute: (input, { signal }) =>
      runTool(
        name,
        signal,
        Effect.gen(function* () {
          const parsed = parseToolInput(tool, input ?? {});
          if (!parsed.ok) {
            return yield* Effect.fromResult(refuse(name, parsed.error));
          }
          const call = tool.call(parsed.value);
          const payload = toObjectPayload(
            readOnly
              ? yield* withAbort(name, signal, deps.read(call))
              : yield* deps.write(call)
          );
          return tool.transform?.(payload, parsed.value) ?? payload;
        })
      ),
  };
};

const tagsTool = (deps: WebMcpDeps): WebMcpToolDefinition => ({
  name: WEBMCP_TAGS_TOOL_NAME,
  title: "Update Teak card tags",
  description: TAGS_TOOL_DESCRIPTION,
  inputSchema: TAGS_INPUT_SCHEMA,
  annotations: webMcpAnnotations(false),
  execute: (input, { signal }) =>
    runTool(
      WEBMCP_TAGS_TOOL_NAME,
      signal,
      Effect.gen(function* () {
        const args = yield* Effect.fromResult(checkTagsToolInput(input));
        const edits = [
          { action: "addTags", tags: args.add },
          { action: "removeTags", tags: args.remove },
        ] as const;
        for (const { action, tags } of edits) {
          if (tags.length === 0) {
            continue;
          }
          const { failedIds } = yield* deps.editCardTags({
            action,
            cardId: args.cardId,
            tags,
          });
          if (failedIds.length > 0) {
            return yield* Effect.fromResult(
              refuse(WEBMCP_TAGS_TOOL_NAME, "card not found")
            );
          }
        }
        const card = toObjectPayload(
          yield* withAbort(
            WEBMCP_TAGS_TOOL_NAME,
            signal,
            deps.read({
              operationId: "getCard",
              params: { cardId: args.cardId },
              query: { includeTrashed: true },
            })
          )
        );
        return {
          id: args.cardId,
          tags: Array.isArray(card.tags) ? card.tags : [],
        };
      })
    ),
});

export const registerTeakWebMcpTools = (
  modelContext: WebMcpModelContext,
  deps: WebMcpDeps,
  options: RegisterWebMcpToolsOptions = {}
): Effect.Effect<readonly string[], ToolNotInCatalog | ToolNotRegistered> =>
  Effect.gen(function* () {
    const logger = options.logger ?? defaultLogger;
    const catalog = yield* Effect.forEach(
      WEBMCP_CATALOG_TOOL_NAMES,
      catalogTool
    );
    const tools = [
      ...catalog.map((tool) => fromCatalog(tool, deps)),
      tagsTool(deps),
    ];
    for (const tool of tools) {
      yield* Effect.tryPromise({
        try: () =>
          modelContext.registerTool(
            tool,
            options.signal ? { signal: options.signal } : undefined
          ),
        catch: (cause) => new ToolNotRegistered({ cause }),
      });
    }
    logger(`[webmcp] registered tools: ${WEBMCP_TOOL_NAMES.join(", ")}`);
    return WEBMCP_TOOL_NAMES;
  });
