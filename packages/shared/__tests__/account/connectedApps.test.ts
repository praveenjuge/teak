import { expect, test } from "bun:test";
import { connectedAppName } from "../../account/connectedApps";

test("a connected app is named by its Teak surface, then by its host", () => {
  expect(connectedAppName("client_01CLI", "cli")).toBe("Teak CLI");
  const names = {
    "https://chatgpt.com/oauth/client.json": "ChatGPT",
    "https://claude.ai/oauth/claude-code-client-metadata": "Claude Code",
    "https://claude.ai/oauth/mcp-oauth-client-metadata": "Claude",
    "https://editor.example/oauth/client.json": "editor.example",
    // Looks like Claude, but isn't on its host.
    "https://claude.ai.example/oauth/client.json": "claude.ai.example",
    client_01OTHER: "External app",
    "http://claude.ai/oauth/client.json": "External app",
  };
  for (const [clientId, name] of Object.entries(names)) {
    expect(connectedAppName(clientId)).toBe(name);
  }
});
