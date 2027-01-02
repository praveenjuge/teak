import { CARD_TYPE_LABELS, type CardType } from "@teak/shared/constants";

export interface DemoImage {
  full?: string;
  height: number;
  src: string;
  width: number;
}

export interface DemoCard {
  aiTags?: string[];
  colors?: string[];
  content?: string;
  duration?: string;
  favicon?: string;
  favorite?: boolean;
  /** The folder the card is in, which the demo's sidebar counts. */
  folder?: string;
  id: string;
  image?: DemoImage;
  summary?: string;
  tags?: string[];
  title?: string;
  type: CardType;
  url?: string;
}

export const SHORT_NOTE = 80;
export const READING_LIST = "Reading list";

export const noteParts = (content = "") => {
  const breakAt = content.indexOf("\n");
  return breakAt === -1
    ? { body: content.trim(), heading: "" }
    : {
        body: content.slice(breakAt).trim(),
        heading: content.slice(0, breakAt).trim(),
      };
};

export const DEMO_CARD_TYPES: Record<
  CardType,
  { icon: string; label: string }
> = {
  text: { icon: "file-text", label: CARD_TYPE_LABELS.text },
  link: { icon: "link", label: CARD_TYPE_LABELS.link },
  image: { icon: "image", label: CARD_TYPE_LABELS.image },
  video: { icon: "video", label: CARD_TYPE_LABELS.video },
  audio: { icon: "volume-2", label: CARD_TYPE_LABELS.audio },
  document: { icon: "file", label: CARD_TYPE_LABELS.document },
  palette: { icon: "palette", label: CARD_TYPE_LABELS.palette },
  quote: { icon: "quote", label: CARD_TYPE_LABELS.quote },
};

const img = (name: string, width: number, height: number): DemoImage => ({
  src: `/home-demo/${name}.webp`,
  width,
  height,
});

const photo = (name: string, width: number, height: number): DemoImage => ({
  ...img(name, width, height),
  full: `/home-demo/${name}-full.webp`,
});

export const DEMO_COLUMNS: DemoCard[][] = [
  [
    {
      id: "onboarding-critique",
      type: "text",
      content:
        "Onboarding critique: lead with the person's goal, not a feature tour. Cut step three, it repeats the welcome screen.",
      tags: ["critique"],
      summary:
        "Feedback on an onboarding flow: open with the user's goal and remove a duplicate step.",
      aiTags: ["onboarding", "ux", "feedback"],
    },
    {
      id: "inter",
      type: "link",
      folder: READING_LIST,
      title: "Inter font family",
      url: "https://rsms.me/inter/",
      favicon: "/home-demo/favicon-inter.webp",
      image: img("link-inter", 251, 128),
      colors: ["#00CF43", "#FBFCFC", "#313B33"],
      tags: ["fonts"],
      summary:
        "Inter is a variable sans-serif typeface designed for computer screens, with tabular numbers and many OpenType features.",
      aiTags: ["typography", "typeface", "sans-serif", "variable font"],
    },
    {
      id: "vignelli",
      type: "quote",
      content:
        "Styles come and go. Good design is a language, not a style. — Massimo Vignelli",
      summary: "Massimo Vignelli on design as a lasting language.",
      aiTags: ["design", "quote", "vignelli"],
    },
    {
      id: "shadcn",
      type: "link",
      folder: READING_LIST,
      title: "shadcn/ui - The Foundation for your Design System",
      url: "https://ui.shadcn.com",
      favicon: "/home-demo/favicon-shadcn.webp",
      image: img("link-shadcn", 251, 128),
      colors: ["#000000", "#4B4B4B", "#FFFFFF"],
      tags: ["components"],
      summary:
        "Accessible, customizable components you copy into your project to start your own component library.",
      aiTags: ["design system", "components", "react", "ui kit"],
    },
  ],
  [
    {
      id: "hangers",
      type: "video",
      title: "hanger-color-sort.mp4",
      duration: "0:18",
      image: photo("hangers", 480, 607),
      colors: ["#232A29", "#69715C", "#D6C8B1", "#9EB2AA"],
      tags: ["motion"],
      summary:
        "A slow pan along a clothing rail with wooden hangers, sorted by color under a calendar wall.",
      aiTags: ["retail", "color", "fashion", "editorial"],
    },
    {
      id: "harbor",
      type: "palette",
      content: "Harbor palette",
      colors: ["#1D3557", "#457B9D", "#A8DADC", "#F1FAEE", "#E63946"],
      tags: ["palettes"],
      summary: "A cool navy and seafoam palette with one warm red accent.",
      aiTags: ["navy", "coastal", "contrast"],
    },
    {
      id: "refactoring-ui",
      type: "link",
      folder: READING_LIST,
      title: "Refactoring UI",
      url: "https://www.refactoringui.com",
      favicon: "/home-demo/favicon-refactoring.webp",
      image: img("link-refactoring", 251, 122),
      colors: ["#111829", "#343F4D", "#E8E8E8"],
      favorite: true,
      tags: ["books"],
      summary:
        "A book of practical design tactics for developers who want their interfaces to look better without a designer.",
      aiTags: ["ui design", "book", "tactics", "tailwind"],
    },
    {
      id: "type-scale",
      type: "text",
      content:
        "Type scale 12 · 14 · 16 · 20 · 24 · 32 · 48. Body line height 1.5, headings 1.1.",
      tags: ["tokens"],
      summary: "Type scale and line heights for the design system.",
      aiTags: ["typography", "scale", "tokens"],
    },
    {
      id: "signal",
      type: "palette",
      content: "Signal palette",
      colors: ["#2B2D42", "#8D99AE", "#EDF2F4", "#EF233C", "#D90429"],
      tags: ["palettes"],
      summary: "Slate neutrals with two saturated reds for alerts and CTAs.",
      aiTags: ["slate", "red", "ui"],
    },
  ],
  [
    {
      id: "desk",
      type: "image",
      content: "Brand identity flat lay on a desk",
      image: photo("desk", 480, 357),
      colors: ["#C99A78", "#8A5A4F", "#D3C1A5", "#F9F4E7"],
      tags: ["branding"],
      summary:
        "A desk flat lay with a brand book, logo sketches, stationery, and color pencils in warm light.",
      aiTags: ["branding", "flat lay", "stationery", "workspace"],
    },
    {
      id: "building",
      type: "image",
      content: "Brutalist concrete tower",
      image: photo("building", 480, 594),
      colors: ["#AFCFC2", "#5B5645", "#D9E4D5", "#A3A288"],
      tags: ["architecture"],
      summary:
        "A weathered concrete tower with stacked balconies against a pale teal sky.",
      aiTags: ["brutalism", "architecture", "concrete", "texture"],
    },
    {
      id: "kickoff-memo",
      type: "audio",
      title: "Kickoff voice memo.m4a",
      duration: "2:14",
      tags: ["client"],
      summary:
        "Notes from the client kickoff: warmer colors, a bolder wordmark, and a launch in early spring.",
      aiTags: ["meeting", "branding", "voice memo"],
    },
    {
      id: "flower",
      type: "image",
      content: "Coral flowers close-up",
      image: img("flower", 640, 640),
      colors: ["#F58D6C", "#C26756", "#AB3847", "#F8A47C", "#F5B98A"],
      favorite: true,
      summary:
        "A close-up of coral flowers blooming with delicate petals and bright yellow centers.",
      aiTags: ["flower", "bloom", "floral", "nature", "petal"],
    },
  ],
  [
    {
      id: "terracotta",
      type: "palette",
      content: "Terracotta palette",
      colors: ["#E0472F", "#F5EFE6", "#1C1B1A", "#7FA58F", "#E9B04B"],
      tags: ["palettes"],
      summary: "Warm terracotta and mustard balanced by sage and ink.",
      aiTags: ["warm", "earthy", "retro"],
    },
    {
      id: "jacket",
      type: "image",
      content: "Menswear shop interior",
      image: photo("jacket", 480, 597),
      colors: ["#231F1C", "#C9B6A1", "#7E6C60", "#DBD9D5"],
      tags: ["interiors"],
      summary:
        "A shop wall with a navy blazer on a hook, framed prints, and a painted oar on wooden panels.",
      aiTags: ["interior", "retail", "menswear", "wood"],
    },
    {
      id: "nng",
      type: "link",
      folder: READING_LIST,
      title: "10 Usability Heuristics for User Interface Design",
      url: "https://www.nngroup.com/articles/ten-usability-heuristics/",
      favicon: "/home-demo/favicon-nng.webp",
      image: img("link-nng", 252, 128),
      colors: ["#27225C", "#545179", "#F5C518"],
      tags: ["ux"],
      summary:
        "Jakob Nielsen's ten general principles for interaction design, from visibility of system status to error prevention.",
      aiTags: ["usability", "heuristics", "ux research"],
    },
    {
      id: "camera",
      type: "image",
      content: "Vintage rangefinder camera",
      image: photo("camera", 480, 318),
      colors: ["#191E1C", "#433D2E", "#EDE7D5", "#A6916F"],
      summary:
        "A vintage rangefinder camera resting on piano keys in warm, low light.",
      aiTags: ["camera", "vintage", "product", "moody"],
    },
  ],
  [
    {
      id: "rams",
      type: "quote",
      content: "Good design is as little design as possible. — Dieter Rams",
      favorite: true,
      summary: "Dieter Rams' tenth principle of good design.",
      aiTags: ["design", "minimalism", "rams"],
    },
    {
      id: "northwind",
      type: "document",
      title: "Northwind brand guidelines.pdf",
      image: img("doc-northwind", 251, 157),
      colors: ["#F3F0E6", "#1C1B1A", "#D9442B"],
      tags: ["branding", "client"],
      summary:
        "Brand guidelines for Northwind Studio covering logo use, color, typography, and voice.",
      aiTags: ["brand guidelines", "identity", "pdf"],
    },
    {
      id: "laptop-flatlay",
      type: "image",
      content: "Monochrome desk flat lay",
      image: photo("laptop-flatlay", 480, 319),
      colors: ["#4E4E4E", "#969696", "#CDCDCD"],
      summary:
        "A monochrome flat lay of a laptop, a business book, headphones, sunglasses, pens, and keys.",
      aiTags: ["flat lay", "workspace", "monochrome", "minimal"],
    },
    {
      id: "spacing",
      type: "text",
      content: "Spacing tokens 4 · 8 · 12 · 16 · 24 · 32 · 48 · 64",
      tags: ["tokens"],
      summary: "Spacing scale for layout and components.",
      aiTags: ["spacing", "tokens", "layout"],
    },
    {
      id: "laws-of-ux",
      type: "link",
      folder: READING_LIST,
      title: "Laws of UX",
      url: "https://lawsofux.com",
      favicon: "/home-demo/favicon-lawsofux.webp",
      tags: ["ux"],
      summary:
        "A collection of psychology principles designers can use when building interfaces.",
      aiTags: ["psychology", "ux", "principles"],
    },
  ],
];

export const DEMO_CARDS_BY_ID = new Map(
  DEMO_COLUMNS.flat().map((card) => [card.id, card])
);

export function pickDemoColumns(
  ids: readonly string[],
  columnCount = DEMO_COLUMNS.length
): DemoCard[][] {
  const columns: DemoCard[][] = Array.from(
    { length: Math.min(columnCount, ids.length) },
    () => []
  );

  ids.forEach((id, index) => {
    const card = DEMO_CARDS_BY_ID.get(id);
    if (!card) {
      throw new Error(`Unknown demo card id: ${id}`);
    }
    columns[index % columns.length].push(card);
  });

  return columns;
}
