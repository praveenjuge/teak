import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import plugin from "../../plugins/teak/.claude-plugin/plugin.json";
import mcp from "../../plugins/teak/.mcp.json";

const root = join(import.meta.dir, "../..");
const source = join(root, "plugins/teak");
const icon = "./assets/icon.png";
const description =
  "Save links and notes, search your Teak library and revisit your cards.";

const review = {
  commerce: false,
  test_cases: {
    positive: [
      {
        description: "Search by tag",
        prompt: "Find the cards tagged typography in Teak.",
        tools_triggered: "teak_v1_search_cards",
        expected_behavior:
          "Show the Helvetica and International Typographic Style links from the demo library.",
      },
      {
        description: "Revisit recent cards",
        prompt: "Show my five most recent Teak cards.",
        tools_triggered: "teak_v1_list_cards",
        expected_behavior: "Show up to five cards, newest first.",
      },
      {
        description: "Browse favorites",
        prompt: "Which links have I starred in Teak?",
        tools_triggered: "teak_v1_list_favorite_cards",
        expected_behavior:
          "Include the Teak GitHub repository and omit links that are not favorites.",
      },
      {
        description: "Read a saved note",
        prompt: "What did I write on my Dieter Rams link in Teak?",
        tools_triggered: "teak_v1_search_cards, teak_v1_get_card",
        expected_behavior:
          "Find the link and report the note about using ten principles for the redesign review.",
      },
      {
        description: "Save a note",
        prompt:
          "Save this note in Teak with the tag redesign: Compare the two navigation drafts on Friday.",
        tools_triggered: "teak_v1_create_card",
        expected_behavior:
          "Create a text card with the supplied note and redesign tag and confirm the save.",
      },
    ],
    negative: [
      {
        description: "Unrelated writing",
        prompt: "Write a short poem about teak trees.",
      },
      {
        description: "Outside the connected library",
        prompt: "Read the private cards of another Teak user.",
      },
      {
        description: "Unsupported sharing",
        prompt: "Email my Teak library to my team.",
      },
    ],
  },
};

const manifest = {
  name: plugin.name,
  version: plugin.version,
  description,
  author: plugin.author,
  homepage: plugin.homepage,
  repository: plugin.repository,
  license: plugin.license,
  skills: "./skills/",
  mcpServers: "./.mcp.json",
  interface: {
    displayName: plugin.displayName,
    shortDescription: "Save and find your cards",
    longDescription:
      "Save a link, quote or note from a conversation to Teak. Search your private library by topic, tag or website, revisit recent saves and open the original sources. Browse images and color palettes as cards in supported clients. Organize your finds with folders and favorites. Sign in with your Teak account to get started.",
    developerName: plugin.author.name,
    category: "Productivity",
    capabilities: [
      "Save links and notes",
      "Search saved cards",
      "Revisit recent cards and favorites",
      "Organize cards with tags and folders",
    ],
    websiteURL: plugin.author.url,
    supportURL: plugin.supportUrl,
    privacyPolicyURL: plugin.privacyPolicyUrl,
    termsOfServiceURL: plugin.termsOfServiceUrl,
    defaultPrompt: [
      "Save this conversation’s key takeaways as a note in Teak.",
      "Find the typography references I saved in Teak.",
      "Show me my five most recent Teak cards.",
    ],
    composerIcon: icon,
    logo: icon,
  },
  extensions: {
    "com.openai": {
      review,
      publication: {
        release_notes:
          "Initial release with card search, saving, recent cards, favorites and library organization.",
      },
    },
  },
};

const auth = {
  type: "oauth",
  authorizationUrl: "https://teak.authkit.app/oauth2/authorize",
  tokenUrl: "https://teak.authkit.app/oauth2/token",
  client: { mode: "cimd" },
  baseScopes: ["openid", "profile", "email", "offline_access"],
};

const marketplace = {
  name: "teak-local",
  plugins: [
    {
      name: plugin.name,
      source: { source: "local", path: "./plugins/teak" },
      policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
      category: manifest.interface.category,
    },
  ],
};

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function pluginFiles() {
  return {
    ".codex-plugin/plugin.json": json(manifest),
    ".mcp.json": json({
      mcpServers: {
        teak: {
          ...mcp.mcpServers.teak,
          extensions: { "com.openai": { auth } },
        },
      },
    }),
    "skills/teak/SKILL.md": readFileSync(join(source, "skills/teak/SKILL.md")),
    "assets/icon.png": readFileSync(join(source, ".claude-plugin/icon.png")),
    LICENSE: readFileSync(join(source, "LICENSE")),
  };
}

// A fixed timestamp keeps teak.zip byte-for-byte the same between builds.
const ZIP_TIME = new Date(2000, 0, 1).getTime();

export function openAIPluginZip(files = pluginFiles()) {
  const entries = Object.entries(files).map(([name, data]) => [
    name,
    new File([data], name, { lastModified: ZIP_TIME }),
  ]);
  return new Bun.Archive(Object.fromEntries(entries), {
    format: "zip",
  }).bytes();
}

if (import.meta.main) {
  const out = join(root, "dist/openai");
  const index = join(out, ".agents/plugins/marketplace.json");
  mkdirSync(dirname(index), { recursive: true });
  writeFileSync(index, json(marketplace));
  const files = pluginFiles();
  for (const [name, data] of Object.entries(files)) {
    const path = join(out, "plugins/teak", name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
  await Bun.write(join(out, "teak.zip"), await openAIPluginZip(files));
}
