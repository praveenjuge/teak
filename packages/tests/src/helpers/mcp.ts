import {
  Client,
  StreamableHTTPClientTransport,
  type VersionNegotiationMode,
} from "@modelcontextprotocol/client";
import { Effect, flow } from "effect";
import { env } from "./env";

/**
 * Connects to Teak's MCP server, on the 2026-07-28 protocol unless `legacy`
 * asks for the 2025 `initialize` handshake most MCP clients still run.
 */
export const connectMcpEffect = Effect.fn("connectMcp")(function* (
  apiKey: string,
  mode: VersionNegotiationMode = { pin: "2026-07-28" }
) {
  const client = new Client(
    { name: "teak-e2e", version: "1.0.0" },
    { versionNegotiation: { mode } }
  );
  const transport = new StreamableHTTPClientTransport(new URL(env.mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
  });
  yield* Effect.tryPromise(() => client.connect(transport)).pipe(
    Effect.onError(() =>
      Effect.ignore(Effect.tryPromise(() => client.close()))
    ),
    Effect.catch((error) => Effect.die(error.cause))
  );
  return client;
});
export const connectMcp = flow(connectMcpEffect, Effect.runPromise);
