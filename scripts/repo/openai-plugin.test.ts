import { expect, test } from "bun:test";
import { TEAK_V1_TOOLS } from "@teak/api/mcp/catalog";
import { strFromU8, unzipSync } from "fflate";
import plugin from "../../plugins/teak/.claude-plugin/plugin.json";
import { openAIPluginZip } from "./openai-plugin";

const files = unzipSync(openAIPluginZip());
const manifest = JSON.parse(strFromU8(files[".codex-plugin/plugin.json"]));

test("the directory ZIP resolves its assets and connects with public OAuth settings", () => {
  expect(manifest.version).toBe(plugin.version);
  for (const path of [
    manifest.interface.logo,
    manifest.interface.composerIcon,
    manifest.mcpServers,
    `${manifest.skills}teak/SKILL.md`,
  ]) {
    expect(files[path.slice(2)]?.length).toBeGreaterThan(0);
  }
  const { teak } = JSON.parse(strFromU8(files[".mcp.json"])).mcpServers;
  expect(teak.url).toBe("https://teakvault.com/mcp");
  const auth = teak.extensions["com.openai"].auth;
  expect(auth.type).toBe("oauth");
  expect(auth.client).toEqual({ mode: "cimd" });
  for (const url of [auth.authorizationUrl, auth.tokenUrl]) {
    expect(new URL(url).origin).toBe("https://teak.authkit.app");
  }
});

test("the directory review exercises real Teak tools within listing limits", () => {
  const cases = manifest.extensions["com.openai"].review.test_cases;
  expect(cases.positive).toHaveLength(5);
  expect(cases.negative).toHaveLength(3);
  const tools = new Set(TEAK_V1_TOOLS.map((tool) => tool.name));
  for (const item of cases.positive) {
    for (const name of item.tools_triggered.split(", ")) {
      expect(tools.has(name)).toBe(true);
    }
  }
  expect(manifest.interface.shortDescription.length).toBeLessThanOrEqual(30);
  const { capabilities } = manifest.interface;
  expect(Array.isArray(capabilities)).toBe(true);
  expect(capabilities.length).toBeLessThanOrEqual(20);
  for (const capability of capabilities) {
    expect(typeof capability).toBe("string");
    expect(capability.trim().length).toBeGreaterThan(0);
    expect(capability.length).toBeLessThanOrEqual(120);
  }
  expect(manifest.interface.defaultPrompt.length).toBeLessThanOrEqual(3);
  for (const prompt of manifest.interface.defaultPrompt) {
    expect(prompt.length).toBeLessThanOrEqual(128);
  }
});
