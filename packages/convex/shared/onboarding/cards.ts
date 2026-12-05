import type { Doc } from "../../_generated/dataModel";
import type { CardType } from "../constants";
import { AUDIO_TRANSCRIPT, AUDIO_WAVEFORM } from "./processed";

// The getting-started cards a new account gets, and how the files some of
// them carry are stored. Free of Convex, so Convex's onboarding
// (`card/defaultCards.ts`, `card/onboardingFiles.ts`) and teak-api's
// (apps/api-worker/src/background/onboarding.ts) add the same cards.

const createColor = (
  hex: string,
  name?: string
): {
  hex: string;
  name?: string;
  rgb?: { r: number; g: number; b: number };
  hsl?: { h: number; s: number; l: number };
} => ({
  hex,
  ...(name && { name }),
});

export interface DefaultCardDef {
  aiSummary?: string;
  aiTags?: string[];
  aiTranscript?: string;
  colors?: ReturnType<typeof createColor>[];
  content: string;
  createdAt?: number;
  fileKey?: string;
  fileMetadata?: Doc<"cards">["fileMetadata"];
  isArchived?: boolean;
  isDeleted?: boolean;
  isFavorited?: boolean;
  metadata?: Doc<"cards">["metadata"];
  metadataDescription?: string;
  metadataTitle?: string;
  notes?: string;
  onboarding?: string;
  runProcessing?: boolean;
  scrubKey?: string;
  sourceTitle?: string;
  sourceUrl?: string;
  tags?: string[];
  thumbnailKey?: string;
  type: CardType;
  url?: string;
}

export const isOnboardingCard = (card: { onboarding?: string }): boolean =>
  card.onboarding !== undefined;

export const ONBOARDING_TAG = "getting-started";
export const ONBOARDING_FOLDER = {
  name: "Start here",
  color: "orange",
} as const;
export const ONBOARDING_SMART_FOLDER = {
  name: "Moodboard",
  color: "pink",
  query: "type:image type:palette",
} as const;

export type OnboardingSlot =
  | "file"
  | "linkImage"
  | "screenshot"
  | "scrub"
  | "thumbnail";

export interface OnboardingUpload {
  mimeType: string;
  name: string;
  slot: OnboardingSlot;
  source: string;
}

export interface OnboardingStored {
  fileSize?: number;
  keys: Partial<Record<OnboardingSlot, string>>;
  onboarding: string;
}

export interface OnboardingCardDef extends DefaultCardDef {
  onboarding: string;
  uploads?: OnboardingUpload[];
}

const WELCOME_CONTENT = `Welcome to Teak, a home for everything that inspires you. Save links, images, videos, voice memos, PDFs, colors, and notes, and Teak helps you find them again.

## Save anything

- **Paste** a link, a note, or a hex color like #FF6B6B
- **Drop in** screenshots, mockups, videos, PDFs, and design files
- **Share** from your phone, or right-click any page with the browser extension

## Try these

- [ ] Save a link to a site you love
- [ ] Drop in a screenshot or a photo
- [ ] Search \`orange\` to find cards by color
- [ ] Open the **Moodboard** smart folder in the sidebar
- [ ] Get Teak on your phone and Mac from the Teak Apps card

These cards live in the **Start here** folder. When you're done exploring, select them and move them to Trash.`;

export const ONBOARDING_CARDS: OnboardingCardDef[] = [
  {
    onboarding: "welcome",
    type: "text",
    content: WELCOME_CONTENT,
    aiTags: ["welcome", "getting-started", "checklist"],
    aiSummary:
      "How to save links, images, files, and colors in Teak, with a checklist of first things to try.",
    isFavorited: true,
  },
  {
    onboarding: "image",
    type: "image",
    content: "",
    uploads: [
      {
        slot: "file",
        source: "coral-lily.webp",
        name: "Coral lily.webp",
        mimeType: "image/webp",
      },
    ],
    metadataTitle: "Coral lily.webp",
    fileMetadata: {
      extension: "webp",
      fileName: "Coral lily.webp",
      kind: "image",
      mimeType: "image/webp",
      width: 2400,
      height: 1600,
    },
    colors: [
      createColor("#FFA050"),
      createColor("#FFB060"),
      createColor("#FF9040"),
      createColor("#FFA040"),
      createColor("#FFC080"),
    ],
    aiTags: ["flower", "lily", "petal", "pollen", "macro", "nature"],
    aiSummary:
      "A macro close-up of an orange lily, focused on stamens covered in yellow pollen.",
    notes:
      "Teak pulled the colors out of this photo and tagged what's in it, so searching orange or lily finds it.",
  },
  {
    onboarding: "palette",
    type: "palette",
    content: "Sunset palette",
    colors: [
      createColor("#FF6B6B", "Coral Red"),
      createColor("#FFA06B", "Sunset Orange"),
      createColor("#FFD93D", "Golden Yellow"),
      createColor("#6BCB77", "Fresh Green"),
      createColor("#4D96FF", "Sky Blue"),
    ],
    notes:
      "Paste a few hex codes and Teak saves them as a palette. Click a swatch to copy its hex code.",
    aiTags: ["palette", "colors", "sunset", "warm", "ui"],
    aiSummary:
      "A warm sunset palette from coral red to sky blue, ready for a brand or UI.",
  },
  {
    onboarding: "video",
    type: "video",
    content: "",
    uploads: [
      {
        slot: "file",
        source: "find-anything-in-teak.mp4",
        name: "Find anything in Teak.mp4",
        mimeType: "video/mp4",
      },
      {
        slot: "thumbnail",
        source: "tour-thumbnail.jpg",
        name: "thumbnail.jpg",
        mimeType: "image/jpeg",
      },
      {
        slot: "scrub",
        source: "tour-scrub.jpg",
        name: "scrub.jpg",
        mimeType: "image/jpeg",
      },
    ],
    metadataTitle: "Find anything in Teak.mp4",
    fileMetadata: {
      extension: "mp4",
      fileName: "Find anything in Teak.mp4",
      kind: "motion",
      mimeType: "video/mp4",
      width: 1920,
      height: 1200,
      duration: 29.8,
      scrub: { frames: 10, frameWidth: 360, frameHeight: 224 },
    },
    aiTags: ["teak", "search", "interface", "design", "workspace"],
    aiSummary:
      "A short screen recording of Teak: finding a photo by color, a voice memo by a spoken word, and a smart folder of images and palettes.",
    notes:
      "A short tour: find a photo by its color, a voice memo by what was said, and a smart folder that fills itself. Hover a video in the grid to scrub through it.",
  },
  {
    onboarding: "audio",
    type: "audio",
    content: "",
    uploads: [
      {
        slot: "file",
        source: "brand-refresh-voice-memo.m4a",
        name: "Brand refresh voice memo.m4a",
        mimeType: "audio/mp4",
      },
    ],
    metadataTitle: "Brand refresh voice memo.m4a",
    fileMetadata: {
      extension: "m4a",
      fileName: "Brand refresh voice memo.m4a",
      kind: "audio",
      mimeType: "audio/mp4",
      duration: 17.8,
      waveform: AUDIO_WAVEFORM,
    },
    aiTranscript: AUDIO_TRANSCRIPT,
    aiTags: ["studio", "brand", "refresh", "coral", "serif", "layout"],
    aiSummary:
      "A note on the studio brand refresh: a coral main button, a warm serif headline, and calmer, roomier spacing.",
    notes:
      "Record a voice memo in Teak, or upload one. Teak writes out what was said, so searching serif finds this card.",
  },
  {
    onboarding: "document",
    type: "document",
    content: "",
    uploads: [
      {
        slot: "file",
        source: "teak-search-cheat-sheet.pdf",
        name: "Teak search cheat sheet.pdf",
        mimeType: "application/pdf",
      },
      {
        slot: "thumbnail",
        source: "cheat-sheet-thumbnail.png",
        name: "thumbnail.png",
        mimeType: "image/png",
      },
    ],
    metadataTitle: "Teak search cheat sheet.pdf",
    fileMetadata: {
      extension: "pdf",
      fileName: "Teak search cheat sheet.pdf",
      kind: "pdf",
      mimeType: "application/pdf",
      width: 1132,
      height: 1600,
    },
    aiTags: ["teak", "search", "filter", "moodboard", "pdf", "design"],
    aiSummary:
      "A one-page guide to searching in Teak: by color and style, by type, tag, site, and folder, by date, and by words.",
    notes:
      "Every search trick on one page. Teak reads the text inside PDFs, Office files, and design files, so you can search for what's in them.",
  },
  {
    onboarding: "quote",
    type: "quote",
    content: "Good design is as little design as possible.",
    notes:
      "Dieter Rams. Save any text wrapped in quotation marks and Teak keeps it as a quote.",
    aiTags: ["quote", "design", "dieter-rams", "minimalism"],
    aiSummary:
      "Dieter Rams on restraint: good design uses as little design as possible.",
  },
  {
    onboarding: "link",
    type: "link",
    content: "https://teakvault.com/apps",
    url: "https://teakvault.com/apps",
    uploads: [
      {
        slot: "linkImage",
        source: "apps-image.webp",
        name: "image.webp",
        mimeType: "image/webp",
      },
      {
        slot: "screenshot",
        source: "apps-screenshot.jpg",
        name: "screenshot.jpg",
        mimeType: "image/jpeg",
      },
    ],
    metadataTitle: "Teak Apps",
    metadataDescription:
      "Save ideas with Teak on Mac, iPhone, iPad, Android, web, browser extensions, and Raycast. Connect your library through the API, MCP, CLI, and agent skills.",
    metadata: {
      linkPreview: {
        source: "teak",
        status: "success",
        url: "https://teakvault.com/apps",
        finalUrl: "https://teakvault.com/apps",
        canonicalUrl: "https://teakvault.com/apps",
        title: "Teak Apps",
        description:
          "Save ideas with Teak on Mac, iPhone, iPad, Android, web, browser extensions, and Raycast. Connect your library through the API, MCP, CLI, and agent skills.",
        siteName: "Teak",
        author: "Teak Team",
        publisher: "Teak",
        faviconUrl: "https://teakvault.com/favicon.ico",
        imageUrl: "https://teakvault.com/hero-image.png",
        imageWidth: 1600,
        imageHeight: 840,
        screenshotWidth: 2560,
        screenshotHeight: 1440,
      },
      linkCategory: {
        category: "other",
        confidence: 0.35,
        detectedProvider: "teakvault.com",
        fetchedAt: 0,
        imageUrl: "https://teakvault.com/hero-image.png",
        sourceUrl: "https://teakvault.com/apps",
      },
    },
    aiTags: ["teak", "apps", "mac", "iphone", "raycast", "productivity"],
    aiSummary:
      "Where to get Teak: apps for Mac, iPhone, and iPad, the web, browser extensions, and Raycast, plus the API, MCP, CLI, and agent skills.",
    notes:
      "Links get a preview, a screenshot, and a summary on their own. Get Teak for iPhone, iPad, Mac, Chrome, Safari, and Raycast here.",
  },
];

export const finishOnboardingCard = (
  def: OnboardingCardDef,
  stored: OnboardingStored | undefined,
  now: number
): DefaultCardDef | null => {
  const { uploads, ...card } = def;
  const keys = stored?.keys ?? {};
  if (uploads?.some((upload) => !keys[upload.slot])) {
    if (card.type !== "link") {
      return null;
    }
    const { metadata: _metadata, ...unprocessed } = card;
    return {
      ...unprocessed,
      aiSummary: undefined,
      aiTags: undefined,
      metadataDescription: undefined,
      metadataTitle: undefined,
      runProcessing: true,
    };
  }
  const linkPreview = card.metadata?.linkPreview;
  const linkCategory = card.metadata?.linkCategory;
  return {
    ...card,
    ...(keys.file ? { fileKey: keys.file } : {}),
    ...(keys.thumbnail ? { thumbnailKey: keys.thumbnail } : {}),
    ...(keys.scrub ? { scrubKey: keys.scrub } : {}),
    ...(card.fileMetadata
      ? { fileMetadata: { ...card.fileMetadata, fileSize: stored?.fileSize } }
      : {}),
    ...(card.metadata
      ? {
          metadata: {
            ...card.metadata,
            ...(linkPreview && {
              linkPreview: {
                ...linkPreview,
                fetchedAt: now,
                imageStorageKey: keys.linkImage,
                imageUpdatedAt: now,
                screenshotStorageKey: keys.screenshot,
                screenshotUpdatedAt: now,
              },
            }),
            ...(linkCategory && {
              linkCategory: { ...linkCategory, fetchedAt: now },
            }),
          },
        }
      : {}),
  };
};

/** The role in its stored key of each file slot (`buildCardObjectKey`). */
export const ONBOARDING_SLOT_ROLES: Record<OnboardingSlot, string> = {
  file: "file",
  linkImage: "link-preview-image",
  screenshot: "screenshot",
  scrub: "scrub",
  thumbnail: "thumbnail",
};

/**
 * The files to store for the cards that carry some, each under the key
 * `objectKey` gives its role and name in the new account.
 */
export const planOnboardingFiles = (
  objectKey: (file: { fileName: string; role: string }) => string
) =>
  ONBOARDING_CARDS.filter((card) => card.uploads?.length).map((card) => ({
    onboarding: card.onboarding,
    files: (card.uploads ?? []).map((upload) => ({
      contentType: upload.mimeType,
      key: objectKey({
        role: ONBOARDING_SLOT_ROLES[upload.slot],
        fileName: upload.name,
      }),
      slot: upload.slot,
      source: upload.source,
    })),
  }));
