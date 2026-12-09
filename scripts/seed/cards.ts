// Teak's sample libraries, in one place. `seed.ts` saves a set into an
// account through the SDK:
//
// - `demo`: a varied library for demos and the account Claude's directory
//   reviewers sign in with (.agents/runbooks/claude-directory.md).
// - `showcase`: the library every store and docs screenshot shows
//   (scripts/screenshots). Its files are in `files/`, with sources and
//   licenses here.
//
// The Core Worker's dev seed packs (apps/core-worker/src/backend/devSeed) are
// separate: they write finished cards straight into a local vault, in states
// the API can't make.

import type { FolderColor } from "../../packages/sdk/src/index.ts";

export type SeedCard = {
  favorite?: boolean;
  /** A folder of the set, by name. */
  folder?: string;
  notes?: string;
  tags?: string[];
} & (
  | {
      kind: "file";
      /** The name the card gets. */
      file: string;
      /** Where the file is, from the repository root; `files/<file>` if left out. */
      path?: string;
      source?: string;
      license?: string;
    }
  | { kind: "link"; url: string }
  | {
      /** `text` is saved without a type, so Teak detects quotes and palettes. */
      kind: "text" | "quote" | "palette";
      content: string;
      title?: string;
    }
);

export type SeedFolder =
  | { color: FolderColor; kind?: "manual"; name: string }
  | { kind: "smart"; name: string; query: string };

export interface SeedSet {
  cards: SeedCard[];
  folders: SeedFolder[];
}

type Extra = Pick<SeedCard, "favorite" | "folder" | "notes">;

const link = (url: string, tags: string[], extra: Extra = {}): SeedCard => ({
  ...extra,
  kind: "link",
  tags,
  url,
});

/** Saved without a type, so Teak detects quotes and palettes as it would. */
const text = (
  content: string,
  tags: string[],
  extra: Extra = {}
): SeedCard => ({
  ...extra,
  content,
  kind: "text",
  tags,
});

const DEMO_FOLDERS: SeedFolder[] = [
  { color: "orange", name: "Design inspiration" },
  { color: "blue", name: "Reading list" },
  { color: "green", name: "Redesign" },
  { kind: "smart", name: "Palettes", query: "type:palette" },
];

const DEMO_CARDS: SeedCard[] = [
  link("https://en.wikipedia.org/wiki/Bauhaus", ["design", "history"], {
    folder: "Design inspiration",
  }),
  link(
    "https://en.wikipedia.org/wiki/International_Typographic_Style",
    ["typography", "design", "history"],
    { favorite: true, folder: "Design inspiration" }
  ),
  link("https://en.wikipedia.org/wiki/Dieter_Rams", ["design", "product"], {
    folder: "Design inspiration",
    notes: "Ten principles for good design: use them for the redesign review.",
  }),
  link("https://en.wikipedia.org/wiki/Massimo_Vignelli", ["design"], {
    folder: "Design inspiration",
  }),
  link("https://en.wikipedia.org/wiki/Helvetica", ["typography", "fonts"]),
  link("https://en.wikipedia.org/wiki/Golden_ratio", ["design", "math"]),
  link("https://en.wikipedia.org/wiki/Color_theory", ["color", "design"], {
    folder: "Redesign",
  }),
  link(
    "https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_grid_layout",
    ["css", "layout", "frontend"],
    { folder: "Redesign" }
  ),
  link(
    "https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_flexible_box_layout",
    ["css", "layout", "frontend"]
  ),
  link(
    "https://developer.mozilla.org/en-US/docs/Web/Accessibility",
    ["accessibility", "frontend"],
    { favorite: true, folder: "Redesign" }
  ),
  link("https://developer.mozilla.org/en-US/docs/Web/CSS/color_value/oklch", [
    "css",
    "color",
  ]),
  link("https://web.dev/articles/vitals", ["performance", "frontend"], {
    folder: "Reading list",
  }),
  link("https://www.w3.org/WAI/standards-guidelines/wcag/", ["accessibility"]),
  link("https://github.com/praveenjuge/teak", ["open-source", "teak"], {
    favorite: true,
  }),
  link("https://react.dev/learn", ["react", "frontend"], {
    folder: "Reading list",
  }),
  link("https://bun.sh/docs", ["tools", "javascript"]),
  link("https://modelcontextprotocol.io/introduction", ["ai", "mcp"], {
    folder: "Reading list",
    notes: "How Claude talks to Teak.",
  }),
  link("https://en.wikipedia.org/wiki/Zettelkasten", ["notes", "knowledge"], {
    favorite: true,
    folder: "Reading list",
  }),
  link("https://en.wikipedia.org/wiki/Commonplace_book", ["notes", "history"], {
    folder: "Reading list",
  }),
  link("https://en.wikipedia.org/wiki/Spaced_repetition", [
    "learning",
    "knowledge",
  ]),
  link("https://en.wikipedia.org/wiki/Brutalist_architecture", [
    "architecture",
    "inspiration",
  ]),
  link("https://en.wikipedia.org/wiki/Mid-century_modern", [
    "architecture",
    "design",
    "inspiration",
  ]),
  link("https://en.wikipedia.org/wiki/Wabi-sabi", ["inspiration", "design"]),
  link("https://www.youtube.com/watch?v=jNQXAC9IVRw", ["video", "history"]),
  text(
    "# Redesign checklist\n\n- Audit color contrast against WCAG AA\n- Move the type scale to a 1.25 ratio\n- Replace the grid with CSS subgrid\n- Test the new navigation with five people",
    ["redesign", "todo"],
    { favorite: true, folder: "Redesign" }
  ),
  text(
    "# Interview notes: onboarding\n\nPeople skip the tour, then look for import. Show import on the empty library instead of a tour. Three of five asked how search by color works.",
    ["research", "onboarding"],
    { folder: "Redesign" }
  ),
  text(
    "# Reading habits\n\nSave first, read on Sunday. Tag anything worth a second look with `revisit`.",
    ["notes", "habits"]
  ),
  text(
    "# Gift ideas\n\n- Field notebook for Sam\n- Pour-over kettle\n- A print from the Bauhaus archive shop",
    ["personal", "ideas"]
  ),
  text(
    "# Talk outline: designing for recall\n\n1. Why we lose what we save\n2. Search by meaning, not folders\n3. Resurfacing: shuffle and revisit\n4. Demo",
    ["talks", "knowledge"]
  ),
  text(
    "# Weekly review\n\nWhat did I save that I used? What did I save that I never opened? Archive the second list.",
    ["habits", "todo"]
  ),
  text(
    '"Good design is as little design as possible." — Dieter Rams',
    ["quotes", "design"],
    { favorite: true }
  ),
  text('"Simplicity is prerequisite for reliability." — Edsger W. Dijkstra', [
    "quotes",
    "engineering",
  ]),
  text(
    '"The details are not the details. They make the design." — Charles Eames',
    ["quotes", "design"]
  ),
  text('"What we see depends mainly on what we look for." — John Lubbock', [
    "quotes",
    "inspiration",
  ]),
  text('"Make it work, make it right, make it fast." — Kent Beck', [
    "quotes",
    "engineering",
  ]),
  text("#1F2937 #F97316 #FDBA74 #FFF7ED", ["palette", "warm"], {
    favorite: true,
  }),
  text("#0F172A #1E3A8A #3B82F6 #BFDBFE #F8FAFC", ["palette", "cool"]),
  text("#14532D #16A34A #86EFAC #F0FDF4", ["palette", "nature"]),
  text("#3F3F46 #A1A1AA #E4E4E7 #FAFAFA", ["palette", "neutral"]),
  text("#7C2D12 #EA580C #FACC15 #FEF3C7 #1C1917", ["palette", "autumn"]),
  // Images from the docs home page demo.
  {
    kind: "file",
    file: "Concrete tower.webp",
    path: "apps/docs/public/home-demo/building-full.webp",
    tags: ["architecture", "inspiration"],
    folder: "Design inspiration",
  },
  {
    kind: "file",
    file: "Film camera.webp",
    path: "apps/docs/public/home-demo/camera-full.webp",
    tags: ["photography", "product"],
  },
  {
    kind: "file",
    file: "Designer's desk.webp",
    path: "apps/docs/public/home-demo/desk-full.webp",
    tags: ["workspace", "inspiration"],
    folder: "Design inspiration",
    favorite: true,
  },
  {
    kind: "file",
    file: "Clothes rail.webp",
    path: "apps/docs/public/home-demo/hangers-full.webp",
    tags: ["fashion", "inspiration"],
  },
  {
    kind: "file",
    file: "Denim jacket.webp",
    path: "apps/docs/public/home-demo/jacket-full.webp",
    tags: ["fashion", "product"],
  },
  {
    kind: "file",
    file: "Laptop flat lay.webp",
    path: "apps/docs/public/home-demo/laptop-flatlay-full.webp",
    tags: ["workspace", "product"],
    folder: "Redesign",
  },
];

const UNSPLASH = "Unsplash License";
const AIC = "CC0, Art Institute of Chicago";

const SHOWCASE_CARDS: SeedCard[] = [
  {
    kind: "file",
    file: "Axel Towers, Copenhagen.jpg",
    source: "https://unsplash.com/photos/K67sBVqLLuw",
    license: UNSPLASH,
    notes: "Curves that catch the light. Reference for the Halden lobby.",
    tags: ["architecture", "halden"],
    favorite: true,
  },
  {
    kind: "palette",
    content: "Kyoto moss #2F3A2F #5B6B4E #A3A380 #D6CFB4 #8C5E3C",
    title: "Kyoto moss",
    tags: ["color"],
  },
  {
    kind: "quote",
    content: "Styles come and go. Good design is a language, not a style.",
    notes: "— Massimo Vignelli",
    tags: ["quotes"],
  },
  {
    kind: "file",
    file: "Fallingwater.jpg",
    source: "https://unsplash.com/photos/5JMP-SCGc7I",
    license: UNSPLASH,
    notes: "Wright. The house and the stream as one composition.",
    tags: ["architecture"],
  },
  {
    kind: "text",
    content:
      "Type pairing for the Halden rebrand: a sharp serif for headlines, a quiet grotesk for body. Try 64/72 on the hero and loosen the tracking a touch.",
    tags: ["typography", "halden"],
  },
  {
    kind: "file",
    file: "Pantone swatch book.jpg",
    source: "https://unsplash.com/photos/LPWl2pEVGKc",
    license: UNSPLASH,
    tags: ["color"],
  },
  {
    kind: "link",
    url: "https://fontsinuse.com/",
    tags: ["typography"],
  },
  {
    kind: "file",
    file: "Stoneware vases.jpg",
    source: "https://unsplash.com/photos/R0qthXq3jec",
    license: UNSPLASH,
    tags: ["objects", "texture"],
  },
  {
    kind: "palette",
    content: "Bauhaus primaries #E63946 #F4C430 #1D3557 #F1FAEE #111111",
    title: "Bauhaus primaries",
    tags: ["color"],
    favorite: true,
  },
  {
    kind: "file",
    file: "Under the Wave off Kanagawa.jpg",
    source: "https://www.artic.edu/artworks/24645",
    license: AIC,
    notes: "Hokusai, 1830–33. That blue.",
    tags: ["print", "japan"],
  },
  {
    kind: "quote",
    content: "Design is thinking made visual.",
    notes: "— Saul Bass",
    tags: ["quotes"],
  },
  {
    kind: "file",
    file: "Concrete skylights.jpg",
    source: "https://unsplash.com/photos/Z6NZgwnhEG8",
    license: UNSPLASH,
    tags: ["architecture", "light"],
  },
  {
    kind: "link",
    url: "https://developer.apple.com/design/human-interface-guidelines",
    tags: ["ui", "guidelines"],
  },
  {
    kind: "file",
    file: "Eames lounge by the fire.jpg",
    source: "https://unsplash.com/photos/6uYe3CbKb8A",
    license: UNSPLASH,
    tags: ["furniture", "interiors"],
  },
  {
    kind: "file",
    file: "Halden client call.m4a",
    source: "Recorded for this showcase with macOS text to speech",
    license: "Original",
    tags: ["halden", "calls"],
  },
  {
    kind: "file",
    file: "Moulin Rouge, La Goulue.jpg",
    source: "https://www.artic.edu/artworks/82287",
    license: AIC,
    notes: "Toulouse-Lautrec, 1891. Flat color, huge type.",
    tags: ["poster"],
  },
  {
    kind: "link",
    url: "https://lawsofux.com/",
    tags: ["ux"],
  },
  {
    kind: "palette",
    content: "Riso pink and teal #FF48B0 #00838A #FFE800 #F7F3EA #1A1A1A",
    title: "Riso pink and teal",
    tags: ["color", "print"],
  },
  {
    kind: "file",
    file: "Spiral staircase.jpg",
    source: "https://unsplash.com/photos/5l6PTBM2smI",
    license: UNSPLASH,
    tags: ["architecture"],
  },
  {
    kind: "text",
    content:
      "Moodboard brief: warm minimal. Oak, travertine, linen, grainy film photos, lots of air. No stock smiles.",
    tags: ["halden", "moodboard"],
  },
  {
    kind: "file",
    file: "Calligraphy poster.jpg",
    source: "https://unsplash.com/photos/QCVPnnPVTjc",
    license: UNSPLASH,
    tags: ["typography", "poster"],
  },
  {
    kind: "link",
    url: "https://www.itsnicethat.com/",
    tags: ["inspiration"],
  },
  {
    kind: "file",
    file: "Diamond pattern facade.jpg",
    source: "https://unsplash.com/photos/iaquA2snPbk",
    license: UNSPLASH,
    tags: ["architecture", "pattern"],
  },
  {
    kind: "quote",
    content: "Less, but better.",
    notes: "— Dieter Rams",
    tags: ["quotes"],
    favorite: true,
  },
  {
    kind: "file",
    file: "Mishima, Morning Mist.jpg",
    source: "https://www.artic.edu/artworks/10926",
    license: AIC,
    notes: "Hiroshige. Layers of fog as layers of value.",
    tags: ["print", "japan"],
  },
  {
    kind: "link",
    url: "https://m3.material.io/",
    tags: ["ui", "guidelines"],
  },
  {
    kind: "file",
    file: "Leather tub chair.jpg",
    source: "https://unsplash.com/photos/Uxqlfigh6oE",
    license: UNSPLASH,
    tags: ["furniture"],
  },
  {
    kind: "palette",
    content: "Desert modernism #C96F4A #E9C9A0 #7A8B6F #F4EDE2 #3B2F2A",
    title: "Desert modernism",
    tags: ["color"],
  },
  {
    kind: "file",
    file: "Design system on screen.jpg",
    source: "https://unsplash.com/photos/_x335IZXxfc",
    license: UNSPLASH,
    tags: ["ui", "design-systems"],
  },
  {
    kind: "link",
    url: "https://linear.app/now/how-we-redesigned-the-linear-ui",
    tags: ["ui", "process"],
  },
  {
    kind: "file",
    file: "NASA Graphics Standards Manual 1976.pdf",
    source:
      "https://www.nasa.gov/wp-content/uploads/2015/01/nasa_graphics_manual_nhb_1430-2_jan_1976.pdf",
    license: "Public domain, NASA",
    notes: "The worm. Danne & Blackburn's grid is still the best.",
    tags: ["branding", "systems"],
    favorite: true,
  },
  {
    kind: "file",
    file: "Zodiaque, La Plume.jpg",
    source: "https://www.artic.edu/artworks/111986",
    license: AIC,
    tags: ["poster", "art-nouveau"],
  },
  {
    kind: "file",
    file: "White concrete curves.jpg",
    source: "https://unsplash.com/photos/ACt8ycSzpdE",
    license: UNSPLASH,
    tags: ["architecture"],
  },
  {
    kind: "link",
    url: "https://vercel.com/geist/introduction",
    tags: ["ui", "design-systems"],
  },
  {
    kind: "file",
    file: "Peacock and Dragon.jpg",
    source: "https://www.artic.edu/artworks/103918",
    license: AIC,
    notes: "William Morris, 1878. Pattern repeat study.",
    tags: ["pattern", "textile"],
  },
  {
    kind: "link",
    url: "https://www.noguchi.org/",
    tags: ["sculpture", "museum"],
  },
  {
    kind: "file",
    file: "Clay vases.jpg",
    source: "https://unsplash.com/photos/zeGT9j4ltRA",
    license: UNSPLASH,
    tags: ["objects"],
  },
  {
    kind: "quote",
    content: "The details are not the details. They make the design.",
    notes: "— Charles Eames",
    tags: ["quotes"],
  },
  {
    kind: "file",
    file: "Looking up, concrete.jpg",
    source: "https://unsplash.com/photos/mQiZnKwGXW0",
    license: UNSPLASH,
    tags: ["architecture"],
  },
  {
    kind: "link",
    url: "https://rauno.me/craft/interaction-design",
    tags: ["interaction"],
  },
  {
    kind: "link",
    url: "https://www.typewolf.com/",
    tags: ["typography"],
  },
  {
    kind: "file",
    file: "Curved oak ceiling.jpg",
    source: "https://unsplash.com/photos/JS3BH31COQg",
    license: UNSPLASH,
    tags: ["interiors", "wood"],
  },
  {
    kind: "link",
    url: "https://www.are.na/",
    tags: ["inspiration"],
  },
];

export const SEED_SETS = {
  demo: { cards: DEMO_CARDS, folders: DEMO_FOLDERS },
  showcase: { cards: SHOWCASE_CARDS, folders: [] },
} satisfies Record<string, SeedSet>;

export type SeedSetName = keyof typeof SEED_SETS;

// What the docs Features shots add on top of the showcase (`bun run seed
// showcase --apply --docs`), and the names `docs/capture.ts` opens them by.
export const DOCS_FOLDER = "Halden moodboard";
export const DOCS_LINKS_NOTE = "Halden lobby direction";
export const DOCS_TABLE_NOTE = "Halden type scale";
export const DOCS_ARTICLE = "https://en.wikipedia.org/wiki/Fallingwater";
