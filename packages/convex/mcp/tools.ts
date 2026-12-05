import {
  isTeakV1Tool,
  type McpToolResult,
  mcpToolOutcome,
  type PublicApiToolExecutor,
  runTeakV1Tool,
} from "../shared/mcp/tools";
import { captureBackendEvent } from "../telemetry/posthog";

/**
 * Runs one MCP tool (`shared/mcp/tools.ts`) and records `mcp_tool_called`
 * for it, with its duration and outcome, as the caller who made it.
 */
export const callTeakV1Tool = async (
  name: string,
  input: unknown,
  request: Request,
  executor: PublicApiToolExecutor,
  ownerId?: string
): Promise<McpToolResult> => {
  if (!isTeakV1Tool(name)) {
    return await runTeakV1Tool(name, input, request, executor);
  }
  const start = Date.now();
  let outcome: "ok" | "error" | "unauthorized" = "ok";
  let status: number | undefined;
  try {
    const result = await runTeakV1Tool(name, input, request, executor);
    ({ outcome, status } = mcpToolOutcome(result));
    return result;
  } catch (error) {
    outcome = "error";
    throw error;
  } finally {
    await captureBackendEvent("mcp_tool_called", ownerId, {
      duration_ms: Date.now() - start,
      outcome,
      status,
      tool: name,
    });
  }
};
