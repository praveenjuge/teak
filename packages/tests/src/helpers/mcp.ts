import {
  Client,
  StreamableHTTPClientTransport,
  type VersionNegotiationMode,
} from "@modelcontextprotocol/client";
import { env } from "./env";

/**
 * Connects to Teak's MCP server, on the 2026-07-28 protocol unless `legacy`
 * asks for the 2025 `initialize` handshake most MCP clients still run.
 */
export const connectMcp = async (
  apiKey: string,
  mode: VersionNegotiationMode = { pin: "2026-07-28" }
) => {
  const client = new Client(
    { name: "teak-e2e", version: "1.0.0" },
    { versionNegotiation: { mode } }
  );
  const transport = new StreamableHTTPClientTransport(new URL(env.mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
  });
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return client;
};
