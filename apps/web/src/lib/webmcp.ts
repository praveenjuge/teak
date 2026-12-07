import {
  findTeakTool,
  type TeakTool,
  type TeakToolName,
  toObjectPayload,
  toolInputSchema,
} from "@teak/shared/mcp/catalog";
import type { PublicApiOperationCall } from "@teak/shared/publicApiContract";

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

/**
 * Adds and removes named tags on one card. The catalog has no such tool:
 * `teak_v1_update_card` replaces the whole tag list and `teak_v1_bulk_cards`
 * is a batch tool that can also move cards to Trash.
 */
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

const throwIfAborted = (toolName: string, signal: AbortSignal): void => {
  if (signal.aborted) {
    throw new DOMException(
      `${toolName}: tool execution was cancelled`,
      "AbortError"
    );
  }
};

const withAbort = <T>(
  toolName: string,
  signal: AbortSignal,
  work: () => Promise<T>
): Promise<T> => {
  throwIfAborted(toolName, signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener("abort", onAbort);
      reject(
        new DOMException(
          `${toolName}: tool execution was cancelled`,
          "AbortError"
        )
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work().then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const cleanTags = (tags: string[] | undefined): string[] =>
  (tags ?? []).map((tag) => tag.trim()).filter(Boolean);

export interface WebMcpTagsArgs {
  add: string[];
  cardId: string;
  remove: string[];
}

export const normalizeTagsToolInput = (input: unknown): WebMcpTagsArgs => {
  const fail = (problem: string): never => {
    throw new Error(`${WEBMCP_TAGS_TOOL_NAME}: ${problem}`);
  };
  if (!isRecord(input)) {
    return fail("input must be an object");
  }
  const { cardId, add, remove } = input;
  if (!(typeof cardId === "string" && cardId.trim())) {
    return fail('"cardId" must be a non-empty string');
  }
  for (const [name, value] of [
    ["add", add],
    ["remove", remove],
  ] as const) {
    if (value !== undefined && !isStringList(value)) {
      fail(`"${name}" must be an array of strings`);
    }
  }
  const cleanAdd = cleanTags(add as string[] | undefined);
  const cleanRemove = cleanTags(remove as string[] | undefined);
  if (cleanAdd.length === 0 && cleanRemove.length === 0) {
    fail('at least one of "add" or "remove" must be non-empty');
  }
  const removing = new Set(cleanRemove.map((tag) => tag.toLowerCase()));
  const overlap = cleanAdd.filter((tag) => removing.has(tag.toLowerCase()));
  if (overlap.length > 0) {
    fail(`cannot both add and remove ${overlap.join(", ")}`);
  }
  return { add: cleanAdd, cardId: cardId.trim(), remove: cleanRemove };
};

interface ToolIssue {
  message: string;
  path: readonly PropertyKey[];
}

/** Names the argument each problem is in, as `"cardId" Invalid input`. */
const describeIssues = (issues: readonly ToolIssue[]): string =>
  issues
    .map(({ message, path }) =>
      path.length > 0 ? `"${path.map(String).join(".")}" ${message}` : message
    )
    .join("; ");

export interface WebMcpDeps {
  /** Adds or removes tags on one card through the app's own bulk edit. */
  editCardTags: (args: {
    action: "addTags" | "removeTags";
    cardId: string;
    tags: string[];
  }) => Promise<{ failedIds: string[] }>;
  /** Runs a read-only `/v1` operation. */
  read: (call: PublicApiOperationCall, signal: AbortSignal) => Promise<unknown>;
  /** Runs a `/v1` write in order with the app's others; the app reads again. */
  write: (call: PublicApiOperationCall) => Promise<unknown>;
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

const catalogTool = (name: TeakToolName): TeakTool<unknown> => {
  const tool = findTeakTool(name);
  if (!tool) {
    throw new Error(`${name} is not in the MCP catalog`);
  }
  return tool;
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
  name: TeakToolName,
  deps: WebMcpDeps
): WebMcpToolDefinition => {
  const tool = catalogTool(name);
  const readOnly: boolean = tool.annotations.readOnlyHint;
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: toolInputSchema(
      tool.schema
    ) as unknown as WebMcpToolInputSchema,
    annotations: webMcpAnnotations(readOnly),
    execute: async (input, { signal }) => {
      throwIfAborted(name, signal);
      const parsed = tool.schema.safeParse(input ?? {});
      if (!parsed.success) {
        throw new Error(`${name}: ${describeIssues(parsed.error.issues)}`);
      }
      const call = tool.call(parsed.data);
      const payload = toObjectPayload(
        readOnly
          ? await withAbort(name, signal, () => deps.read(call, signal))
          : await deps.write(call)
      );
      return tool.transform?.(payload, parsed.data) ?? payload;
    },
  };
};

const tagsTool = (deps: WebMcpDeps): WebMcpToolDefinition => ({
  name: WEBMCP_TAGS_TOOL_NAME,
  title: "Update Teak card tags",
  description: TAGS_TOOL_DESCRIPTION,
  inputSchema: TAGS_INPUT_SCHEMA,
  annotations: webMcpAnnotations(false),
  execute: async (input, { signal }) => {
    throwIfAborted(WEBMCP_TAGS_TOOL_NAME, signal);
    const args = normalizeTagsToolInput(input);
    const edits = [
      { action: "addTags", tags: args.add },
      { action: "removeTags", tags: args.remove },
    ] as const;
    for (const { action, tags } of edits) {
      if (tags.length === 0) {
        continue;
      }
      const { failedIds } = await deps.editCardTags({
        action,
        cardId: args.cardId,
        tags,
      });
      if (failedIds.length > 0) {
        throw new Error(`${WEBMCP_TAGS_TOOL_NAME}: card not found`);
      }
    }
    const card = toObjectPayload(
      await deps.read(
        {
          operationId: "getCard",
          params: { cardId: args.cardId },
          query: { includeTrashed: true },
        },
        signal
      )
    );
    return {
      id: args.cardId,
      tags: Array.isArray(card.tags) ? card.tags : [],
    };
  },
});

export const registerTeakWebMcpTools = async (
  modelContext: WebMcpModelContext,
  deps: WebMcpDeps,
  options: RegisterWebMcpToolsOptions = {}
): Promise<readonly string[]> => {
  const logger = options.logger ?? defaultLogger;
  const tools = [
    ...WEBMCP_CATALOG_TOOL_NAMES.map((name) => fromCatalog(name, deps)),
    tagsTool(deps),
  ];
  for (const tool of tools) {
    await modelContext.registerTool(
      tool,
      options.signal ? { signal: options.signal } : undefined
    );
  }
  logger(`[webmcp] registered tools: ${WEBMCP_TOOL_NAMES.join(", ")}`);
  return WEBMCP_TOOL_NAMES;
};
