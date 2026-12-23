export type MockId =
  | "ai-agents"
  | "api"
  | "architecture"
  | "blog-agent-session"
  | "blog-card-pipeline"
  | "blog-embedding-models"
  | "blog-monorepo"
  | "blog-self-host"
  | "blog-timeline"
  | "adding-a-feature"
  | "cli"
  | "development"
  | "extension"
  | "mcp"
  | "save-by-email"
  | "sdk"
  | "self-hosting"
  | "testing"
  | "webmcp";

interface ShotBase {
  alt: string;
  backdrop?: [string, string];
  name: string;
  out?: string;
}

export interface WebShot extends ShotBase {
  kind: "web";
  layout: "focus" | "raw" | "window";
}

export interface MockShot extends ShotBase {
  kind: "mock";
  mock: MockId;
}

export type Shot = MockShot | WebShot;

export const DOCS_IMAGES = "apps/docs/content/docs/images";
export const HOME_SHOWCASE = "apps/docs/public/home-showcase";
export const BLOG_IMAGES = "apps/docs/content/blog/images";

export const SHOTS: Shot[] = [
  {
    name: "library",
    kind: "web",
    layout: "window",
    alt: "A Teak library with photos, color palettes, quotes, notes, links and a voice memo, with the sidebar's Everything, Favorites, Tags, Archive, Trash and Settings",
  },
  {
    name: "search",
    kind: "web",
    layout: "window",
    alt: 'Searching "architecture" finds buildings, stairs and interiors by their AI tags, and saved links by their words',
  },
  {
    name: "card-detail",
    kind: "web",
    layout: "window",
    alt: "An image card open in a panel beside the library, with its tags, AI summary and extracted colors",
  },
  {
    name: "command-palette",
    kind: "web",
    layout: "window",
    alt: "The command palette, with Navigate, Actions and their keyboard shortcuts",
  },
  {
    name: "card-types",
    kind: "web",
    layout: "focus",
    alt: "Cards of every type side by side: a note, photos, palettes, quotes, links, a voice memo and a PDF",
  },
  {
    name: "reader",
    kind: "web",
    layout: "window",
    alt: "A saved Wikipedia article open on Read in the panel beside the library, its text in one calm column",
  },
  {
    name: "highlights",
    kind: "web",
    layout: "focus",
    alt: "A highlighted passage in Read at full size, with the card's details listing its highlights",
  },
  {
    name: "view-menu",
    kind: "web",
    layout: "window",
    alt: "The View menu open beside the search box, with card types and sort orders from Newest first to Title A–Z, Site, Recently updated, Recently opened, Shuffle and Revisit",
  },
  {
    name: "pinned-cards",
    kind: "web",
    layout: "window",
    alt: "The Pinned row above the grid, with three pinned cards and no captions",
  },
  {
    name: "folder",
    kind: "web",
    layout: "window",
    alt: "A folder of architecture and interior references, with its color and card count in the header",
  },
  {
    name: "tags",
    kind: "web",
    layout: "window",
    alt: "The Tags page listing every tag with how many cards carry it",
  },
  {
    name: "revisit",
    kind: "web",
    layout: "window",
    alt: "Revisit showing one card at a time, with Archive and Keep",
  },
  {
    name: "note-links",
    kind: "web",
    layout: "window",
    alt: "A note open beside the library, linking two cards, each shown as a pill with the card's type and title",
  },
  {
    name: "note-table",
    kind: "web",
    layout: "window",
    alt: "A note open beside the library, with a type scale table: style, size, line height and tracking",
  },
  {
    name: "link-details",
    kind: "web",
    layout: "window",
    alt: "A Wikipedia link open beside the library, with its lead image, short description and when it was last edited",
  },
  {
    name: "save-by-email",
    kind: "mock",
    mock: "save-by-email",
    alt: "An email forwarded to save@in.teakvault.com, and the link card and attachment it became in Teak",
  },
  {
    name: "settings-account",
    kind: "web",
    layout: "window",
    alt: "Settings → Account, with the plan, appearance, integrations, security and import summaries",
  },
  {
    name: "import",
    kind: "web",
    layout: "window",
    alt: "Settings → Import & export with the import source menu open: browser bookmarks, CSV, a text file of links, Pocket, Raindrop and more",
  },
  {
    name: "export",
    kind: "web",
    layout: "window",
    alt: "Settings → Import & export, with the Start export button in the Export section",
  },
  {
    name: "connected-apps",
    kind: "web",
    layout: "window",
    alt: "Settings → Security showing signed-in devices and connected apps",
  },
  {
    name: "api-keys",
    kind: "web",
    layout: "window",
    alt: "Settings → Integrations with Save by email, apps and extensions, and an API key",
  },
  {
    name: "language",
    kind: "web",
    layout: "focus",
    alt: "Settings → Appearance with the language menu open, listing Teak's eight languages",
  },
  {
    name: "extension",
    kind: "mock",
    mock: "extension",
    alt: "The Teak browser extension's popup over a web page, saying Saved to Teak, with tags and a note",
  },
  {
    name: "cli",
    kind: "mock",
    mock: "cli",
    alt: "A terminal running teak add and teak search, listing matching cards with their types and tags",
  },
  {
    name: "api",
    kind: "mock",
    mock: "api",
    alt: "A POST /v1/cards request beside its JSON response, and the card it made in Teak",
  },
  {
    name: "sdk",
    kind: "mock",
    mock: "sdk",
    alt: "A TypeScript file using teak-sdk to create a card and search the library",
  },
  {
    name: "mcp",
    kind: "mock",
    mock: "mcp",
    alt: "An AI assistant calling Teak's MCP search tool and answering with matching cards",
  },
  {
    name: "webmcp",
    kind: "mock",
    mock: "webmcp",
    alt: "The Teak web app in a browser, with an agent panel listing the page's eight WebMCP tools",
  },
  {
    name: "ai-agents",
    kind: "mock",
    mock: "ai-agents",
    alt: "AI assistants, ChatGPT, scripts and the terminal reach the same Teak library through MCP, the REST API, the SDK and the CLI",
  },
  {
    name: "architecture",
    kind: "mock",
    mock: "architecture",
    alt: "Teak's apps talk to the Core Worker, which keeps every account, processes cards, serves files from R2 and handles save by email",
  },
  {
    name: "adding-a-feature",
    kind: "mock",
    mock: "adding-a-feature",
    alt: "A public API feature moves from the operation to its backend handler, OpenAPI, MCP tool, SDK method, CLI command and the parity row",
  },
  {
    name: "self-hosting",
    kind: "mock",
    mock: "self-hosting",
    alt: "A self-hosted Teak: the web app, WorkOS AuthKit, the Core Worker with its backend, R2 and Workers AI, and optional Polar and save by email",
  },
  {
    name: "development",
    kind: "mock",
    mock: "development",
    alt: "A terminal running bun run dev --detach, which prints the app's URL, sign-in and ports, then bun run doctor with its checks",
  },
  {
    name: "testing",
    kind: "mock",
    mock: "testing",
    alt: "Teak's test layers, from pure functions with bun test up to end-to-end journeys with e2e",
  },
];

SHOTS.push(
  {
    name: "library-web",
    kind: "web",
    layout: "raw",
    out: HOME_SHOWCASE,
    alt: "Teak library with photos, palettes, quotes, notes, links and a voice memo, beside the sidebar",
  },
  {
    name: "search-web",
    kind: "web",
    layout: "raw",
    out: HOME_SHOWCASE,
    alt: "Teak search for architecture, showing buildings, stairs and interiors found by their AI tags",
  },
  {
    name: "organize-web",
    kind: "web",
    layout: "raw",
    out: HOME_SHOWCASE,
    alt: "Teak image card open beside the library, with its notes, tags, AI summary and extracted colors",
  },
  {
    name: "import-web",
    kind: "web",
    layout: "raw",
    out: HOME_SHOWCASE,
    alt: "Teak's Import & export settings with the import source picker and Start export",
  },
  {
    name: "connected-apps-web",
    kind: "web",
    layout: "raw",
    out: HOME_SHOWCASE,
    alt: "Teak security settings showing signed-in devices and the connected Teak CLI",
  }
);

SHOTS.push(
  {
    name: "why-we-built-teak",
    backdrop: ["#fde2e4", "#fdeedc"],
    kind: "web",
    layout: "window",
    out: BLOG_IMAGES,
    alt: "A Teak library showing only images: buildings, vases, posters, prints and interiors in one grid",
  },
  {
    name: "rediscovering-what-you-saved",
    backdrop: ["#ebe3fc", "#fbe4f0"],
    kind: "web",
    layout: "window",
    out: BLOG_IMAGES,
    alt: "Revisit showing one saved photo at a time, with Archive and Keep below it",
  },
  {
    name: "search-by-meaning",
    backdrop: ["#dce8fb", "#d9f2f7"],
    kind: "web",
    layout: "window",
    out: BLOG_IMAGES,
    alt: 'Searching "japanese prints" finds two woodblock prints, though neither title has either word',
  },
  {
    name: "embedding-models",
    backdrop: ["#e1e6fb", "#e2eefb"],
    kind: "mock",
    mock: "blog-embedding-models",
    out: BLOG_IMAGES,
    alt: "Four embedding models compared on recall and ranking, with embeddinggemma-300m chosen",
  },
  {
    name: "build-a-moodboard-in-teak",
    backdrop: ["#fde9d6", "#fcf3cb"],
    kind: "web",
    layout: "window",
    out: BLOG_IMAGES,
    alt: "The Moodboard smart folder, collecting every image and color palette in the library",
  },
  {
    name: "small-features-in-teak",
    backdrop: ["#d9f2e6", "#e9f5d3"],
    kind: "web",
    layout: "window",
    out: BLOG_IMAGES,
    alt: "The keyboard shortcuts sheet, listing shortcuts for the library, an open card and navigation",
  },
  {
    name: "from-link-to-card",
    backdrop: ["#e3e2fb", "#efe3fb"],
    kind: "mock",
    mock: "blog-card-pipeline",
    out: BLOG_IMAGES,
    alt: "A save goes to Convex, a Core Worker Workflow fetches, describes and archives the card step by step, and the card becomes searchable by meaning",
  },
  {
    name: "one-monorepo-every-platform",
    backdrop: ["#d7f0eb", "#dee9fb"],
    kind: "mock",
    mock: "blog-monorepo",
    out: BLOG_IMAGES,
    alt: "Teak's nine apps, from the web app to the Email Worker, above the five packages they share",
  },
  {
    name: "teak-for-ai-agents",
    backdrop: ["#fbe1ec", "#fde7d8"],
    kind: "mock",
    mock: "blog-agent-session",
    out: BLOG_IMAGES,
    alt: "An AI assistant saving an article to Teak with one MCP tool, then searching the library with another",
  },
  {
    name: "self-hosting-teak",
    backdrop: ["#dbeefb", "#e4e4fb"],
    kind: "mock",
    mock: "blog-self-host",
    out: BLOG_IMAGES,
    alt: "A terminal cloning Teak, running it locally with bun run dev, then deploying the Core Worker and the web app to Cloudflare",
  },
  {
    name: "building-teak-in-public",
    backdrop: ["#fbe0de", "#fdecd3"],
    kind: "mock",
    mock: "blog-timeline",
    out: BLOG_IMAGES,
    alt: "A timeline of Teak from the first commit in August 2025 to native apps and search by meaning in October 2026",
  }
);

export const PAGES_WITHOUT_IMAGES = [
  "(legal)/delete-account.mdx",
  "(legal)/privacy-policy.mdx",
  "(legal)/terms-of-service.mdx",
  "(apps)/apple.mdx",
  "(apps)/android.mdx",
  "(apps)/raycast.mdx",
  "(open-source)/workspaces.mdx",
];
