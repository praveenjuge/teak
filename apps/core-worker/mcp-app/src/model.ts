import type { TeakToolName } from "@teak/api/mcp/catalog";
import { type CardType, cardTypes } from "@teak/shared/constants";
import * as Schema from "effect/Schema";
import type { Card } from "teak-sdk";

export type { CardType } from "@teak/shared/constants";

const CARD_TYPES = cardTypes;

const TeakCard = Schema.Struct({
  aiSummary: Schema.NullOr(Schema.String),
  appUrl: Schema.NullOr(Schema.String),
  colors: Schema.Array(
    Schema.Struct({ hex: Schema.String, name: Schema.optional(Schema.String) })
  ),
  content: Schema.String,
  fileName: Schema.NullOr(Schema.String),
  id: Schema.String,
  imageUrl: Schema.NullOr(Schema.String),
  isFavorited: Schema.Boolean,
  notes: Schema.NullOr(Schema.String),
  siteName: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  title: Schema.NullOr(Schema.String),
  type: Schema.Literals(CARD_TYPES),
  url: Schema.NullOr(Schema.String),
});
export type TeakCard = typeof TeakCard.Type;

const ListSource = Schema.Literals(["favorites", "pinned", "recent", "search"]);
export type ListSource = typeof ListSource.Type;

export const CardView = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("loading") }),
  Schema.Struct({ kind: Schema.Literal("error") }),
  Schema.Struct({
    kind: Schema.Literal("list"),
    cards: Schema.Array(TeakCard),
    query: Schema.NullOr(Schema.String),
    source: ListSource,
  }),
  Schema.Struct({ kind: Schema.Literal("card"), card: TeakCard }),
  Schema.Struct({
    kind: Schema.Literal("saved"),
    card: TeakCard,
    resaved: Schema.Boolean,
  }),
]);
export type CardView = typeof CardView.Type;

type JsonObject = Record<string, unknown>;
/**
 * A card as the API sends it: the SDK's `Card` fields, so a misspelt one
 * doesn't compile, with each value checked where it is read.
 */
type ApiCard = { readonly [K in keyof Card]?: unknown };

const isObject = (value: unknown): value is JsonObject =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const httpUrl = (value: unknown): string | null => {
  const raw = text(value);
  if (!(raw && URL.canParse(raw))) {
    return null;
  }

  const url = new URL(raw);
  return url.protocol === "https:" || url.protocol === "http:"
    ? url.href
    : null;
};

const firstLine = (value: string): string | null => {
  const line = value
    .split("\n")
    .map((part) => part.replace(/^[#>*\-\s]+/u, "").trim())
    .find(Boolean);
  return line ? line.slice(0, 140) : null;
};

const hostOf = (url: string | null): string | null => {
  if (!(url && URL.canParse(url))) {
    return null;
  }

  return new URL(url).hostname.replace(/^www\./u, "");
};

const shortUrl = (url: string | null): string | null =>
  url
    ? url
        .replace(/^https?:\/\/(?:www\.)?/u, "")
        .replace(/\/$/u, "")
        .slice(0, 140) || null
    : null;

const cardTitle = (card: ApiCard, type: CardType): string | null => {
  if (type === "link") {
    return (
      text(card.linkPreviewTitle) ??
      text(card.metadataTitle) ??
      shortUrl(httpUrl(card.url))
    );
  }
  if (type === "image" || type === "video" || type === "audio") {
    return text(card.metadataTitle) ?? text(card.fileName);
  }
  if (type === "document") {
    return text(card.fileName) ?? text(card.metadataTitle);
  }
  if (type === "palette") {
    return text(card.metadataTitle);
  }
  return firstLine(typeof card.content === "string" ? card.content : "");
};

/**
 * The image a card shows, picked like the web app: a link's preview image
 * (or the image chosen for it) before its page screenshot, a file's thumbnail
 * before the file. All of them are signed URLs on Teak's files origin.
 */
const cardImage = (card: ApiCard, type: CardType): string | null =>
  type === "link"
    ? (httpUrl(card.linkPreviewImageUrl) ??
      httpUrl(card.thumbnailUrl) ??
      httpUrl(card.screenshotUrl))
    : (httpUrl(card.thumbnailUrl) ??
      (type === "image" ? httpUrl(card.fileUrl) : null) ??
      httpUrl(card.linkPreviewImageUrl) ??
      httpUrl(card.screenshotUrl));

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

export const toTeakCard = (value: unknown): TeakCard | null => {
  if (!isObject(value)) {
    return null;
  }
  const card: ApiCard = value;
  if (typeof card.id !== "string") {
    return null;
  }
  const type = (CARD_TYPES as readonly unknown[]).includes(card.type)
    ? (card.type as CardType)
    : "text";
  const colors = Array.isArray(card.colors)
    ? card.colors.filter(
        (color): color is { hex: string; name?: string } =>
          isObject(color) &&
          typeof color.hex === "string" &&
          /^#[0-9a-f]{3,8}$/iu.test(color.hex)
      )
    : [];
  const url = httpUrl(card.url) ?? httpUrl(card.sourceUrl);
  return {
    aiSummary: text(card.aiSummary),
    appUrl: httpUrl(card.appUrl),
    colors,
    content: typeof card.content === "string" ? card.content : "",
    fileName: text(card.fileName),
    id: card.id,
    imageUrl: cardImage(card, type),
    isFavorited: card.isFavorited === true,
    notes: text(card.notes),
    siteName: text(card.linkSiteName) ?? hostOf(url),
    tags: [...new Set([...strings(card.tags), ...strings(card.aiTags)])],
    title: cardTitle(card, type),
    type,
    url,
  };
};

const fileCardType = (mimeType: unknown): CardType => {
  const kind = typeof mimeType === "string" ? mimeType.split("/")[0] : "";
  return kind === "image" || kind === "video" || kind === "audio"
    ? kind
    : "document";
};

const LIST_SOURCES = new Map<string, ListSource>([
  ["teak_v1_list_cards", "recent"],
  ["teak_v1_list_favorite_cards", "favorites"],
  ["teak_v1_list_pinned_cards", "pinned"],
] satisfies [TeakToolName, ListSource][]);

const listSourceFor = (toolName: string | undefined): ListSource =>
  (toolName === undefined ? undefined : LIST_SOURCES.get(toolName)) ?? "search";

export const viewFromToolResult = ({
  input,
  result,
  toolName,
}: {
  input?: JsonObject;
  result: { isError?: boolean; structuredContent?: unknown };
  toolName?: string;
}): CardView => {
  const payload = result.structuredContent;
  if (result.isError || !isObject(payload)) {
    return { kind: "error" };
  }
  if (Array.isArray(payload.items)) {
    return {
      kind: "list",
      cards: payload.items
        .map(toTeakCard)
        .filter((card): card is TeakCard => card !== null),
      query: text(input?.q),
      source: listSourceFor(toolName),
    };
  }
  if (payload.status === "created") {
    const card = toTeakCard(
      isObject(payload.card)
        ? { appUrl: payload.appUrl, ...payload.card }
        : {
            appUrl: payload.appUrl,
            fileName: input?.fileName,
            id: payload.cardId,
            type: input?.cardType ?? fileCardType(input?.mimeType),
            url: input?.url,
          }
    );
    return card
      ? { kind: "saved", card, resaved: payload.resaved === true }
      : { kind: "error" };
  }
  const card = toTeakCard(payload);
  return card ? { kind: "card", card } : { kind: "error" };
};
