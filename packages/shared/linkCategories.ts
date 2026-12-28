import type { LinkPrice } from "./price";

export const LINK_CATEGORIES = [
  "book",
  "movie",
  "tv",
  "article",
  "news",
  "podcast",
  "music",
  "product",
  "recipe",
  "course",
  "research",
  "event",
  "software",
  "design_portfolio",
  "place",
  "typeface",
  "social_post",
  "app",
  "game",
  "repo",
  "other",
] as const;

export type LinkCategory = (typeof LINK_CATEGORIES)[number];

export const isLinkCategory = (value: string): value is LinkCategory =>
  (LINK_CATEGORIES as readonly string[]).includes(value);

export type LinkDoneVerb =
  | "read"
  | "watched"
  | "listened"
  | "bought"
  | "cooked"
  | "played"
  | "done";

export const LINK_CATEGORY_DONE_VERB: Record<LinkCategory, LinkDoneVerb> = {
  book: "read",
  movie: "watched",
  tv: "watched",
  article: "read",
  news: "read",
  podcast: "listened",
  music: "listened",
  product: "bought",
  recipe: "cooked",
  course: "done",
  research: "read",
  event: "done",
  software: "done",
  design_portfolio: "done",
  place: "done",
  typeface: "done",
  social_post: "done",
  app: "done",
  game: "played",
  repo: "done",
  other: "done",
};

export const ACTIONABLE_LINK_CATEGORIES: ReadonlySet<string> =
  new Set<LinkCategory>([
    "book",
    "movie",
    "tv",
    "article",
    "news",
    "podcast",
    "music",
    "product",
    "recipe",
    "course",
    "event",
    "app",
    "game",
  ]);

export const doneActionLabel = (category?: string | null): LinkDoneVerb =>
  category && isLinkCategory(category)
    ? LINK_CATEGORY_DONE_VERB[category]
    : "done";

export const MASTODON_HOSTS = [
  "mastodon.social",
  "mastodon.online",
  "mas.to",
  "fosstodon.org",
  "hachyderm.io",
  "infosec.exchange",
  "mstdn.social",
] as const;

export interface LinkCategoryDetail {
  icon?: string;
  label: string;
  value: string;
}

export interface LinkCategoryMetadata {
  category: LinkCategory;
  confidence?: number;
  detectedProvider?: string;
  facts?: LinkCategoryDetail[];
  fetchedAt: number;
  imageUrl?: string;
  pdfUrl?: string;
  price?: LinkPrice;
  raw?: Record<string, unknown>;
  rawHasStructured?: boolean;
  rawSha256?: string;
  rawStorageKey?: string;
  rawStructuredFetchedAt?: number;
  sourceUrl: string;
}

export const LINK_CATEGORY_DEFAULT_CONFIDENCE = 0.6;
