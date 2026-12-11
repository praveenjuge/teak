import { formatLinkPrice } from "@teak/shared/price";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import type { Card, CardLinkRef, CardLinks } from "teak-sdk";
import { text as message } from "./i18n";
import { plainOutput } from "./mode";

// Characters a terminal draws two columns wide: CJK, Hangul, fullwidth forms
// and emoji shown as emoji (™ or ↔ without U+FE0F stay one). Combining marks
// and joiners draw none.
const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}|\uFE0F/u;
const ZERO_WIDTH = /^(?:\p{M}|[\u200B-\u200F]|\p{Variation_Selector})+$/u;
const segmenter = new Intl.Segmenter();

/** How many terminal columns a string takes, so wide text still lines up. */
export const displayWidth = (text: string) => {
  let width = 0;
  for (const { segment } of segmenter.segment(text)) {
    if (!ZERO_WIDTH.test(segment)) {
      width += WIDE.test(segment) ? 2 : 1;
    }
  }
  return width;
};

const padDisplay = (text: string, width: number) =>
  text + " ".repeat(Math.max(0, width - displayWidth(text)));

const relativeAge = (ms: number) => {
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  return `${Math.floor(hours / 24)}d`;
};

type CardLineInput =
  | Card
  | {
      content?: string;
      createdAt: number;
      fileName?: string | null;
      id: string;
      isHidden?: boolean;
      metadataTitle?: string | null;
      savedAt?: number;
      tags?: string[];
      type: string;
    };

/**
 * What a listing shows for a card: its text, or for a file card, which has
 * none, its title or file name, so an image or PDF isn't a blank row.
 */
const cardText = (card: CardLineInput) =>
  [card.content, card.metadataTitle, card.fileName]
    .map((value) => (value ?? "").replace(/\s+/g, " ").trim())
    .find(Boolean) ?? "";

/**
 * How long ago a card was last saved: a link saved again moves to the top of
 * the newest-first listing, so its age starts over with it, as in Raycast.
 */
const savedAge = (card: CardLineInput) =>
  relativeAge(Date.now() - (card.savedAt ?? card.createdAt));

/**
 * One card per line. For a person: id, type, a 54-character snippet, up to
 * four tags and how long ago it was last saved, aligned. For a pipe (`plain`): the same fields in
 * full, tab-separated, with the creation time in ISO UTC, so `cut -f` works.
 */
export const formatCardLine = (card: CardLineInput, plain = false) => {
  const text = cardText(card);
  if (plain) {
    return [
      card.id,
      card.type,
      text,
      (card.tags || []).join(","),
      new Date(card.createdAt).toISOString(),
      card.isHidden ? "hidden" : "",
    ].join("\t");
  }
  const snippet =
    text.length > 54
      ? `${text.slice(0, 53)}...`
      : text.padEnd(Math.min(54, Math.max(10, text.length)));
  const tags = (card.tags || [])
    .slice(0, 4)
    .map((tag) => `#${tag}`)
    .join(" ");
  const age = savedAge(card);
  const hidden = card.isHidden ? `  ${message("card.hiddenTag")}` : "";
  return `${card.id}  ${card.type.padEnd(8)}  ${snippet}  ${tags}  ${age}${hidden}`.trim();
};

/** Card lines in the shape stdout needs: aligned for a terminal, tabs for a pipe. */
export const formatCardLines = (cards: CardLineInput[]) =>
  cards.map((card) => formatCardLine(card, plainOutput())).join("\n");

const SNIPPET_CHARS = 54;

const cardCells = (card: CardLineInput) => {
  const text = cardText(card);
  return [
    card.id,
    card.type,
    text.length > SNIPPET_CHARS
      ? `${text.slice(0, SNIPPET_CHARS - 1)}...`
      : text,
    (card.tags || [])
      .slice(0, 4)
      .map((tag) => `#${tag}`)
      .join(" "),
    `${savedAge(card)}${card.isHidden ? ` ${message("card.hiddenTag")}` : ""}`,
  ];
};

const cardHeaders = () => [
  message("table.id"),
  message("table.type"),
  message("table.content"),
  message("table.tags"),
  message("table.age"),
];

/**
 * A listing for a person: a header row, then one card per row in aligned
 * columns. A pipe (`plain`) gets the tab-separated lines with no header.
 */
export const formatCardTable = (
  cards: CardLineInput[],
  plain = plainOutput()
) => {
  if (plain) {
    return cards.map((card) => formatCardLine(card, true)).join("\n");
  }
  const headers = cardHeaders();
  const rows = [headers, ...cards.map(cardCells)];
  const widths = headers.map((_, column) =>
    Math.max(...rows.map((row) => displayWidth(row[column] ?? "")))
  );
  return rows
    .map((row) =>
      row
        .map((cell, column) =>
          column === row.length - 1
            ? cell
            : padDisplay(cell, widths[column] ?? 0)
        )
        .join("  ")
        .trimEnd()
    )
    .join("\n");
};

/**
 * Tags with how many cards carry each: names padded and counts right-aligned
 * for a person, tab-separated for a pipe, so `cut -f` works.
 */
export const formatTagRows = (
  tags: { count: number; name: string }[],
  plain = plainOutput()
) => {
  if (plain) {
    return tags.map((tag) => `${tag.name}\t${tag.count}`);
  }
  const nameWidth = Math.max(0, ...tags.map((tag) => displayWidth(tag.name)));
  const countWidth = Math.max(
    0,
    ...tags.map((tag) => String(tag.count).length)
  );
  return tags.map(
    (tag) =>
      `${padDisplay(tag.name, nameWidth)}  ${String(tag.count).padStart(countWidth)}`
  );
};

const TRANSCRIPT_PREVIEW_CHARS = 600;

const fileLine = (card: Card) => {
  if (!card.fileName) {
    return null;
  }
  const size = card.fileSize ? ` (${formatBytes(card.fileSize)})` : "";
  return `file: ${card.fileName}${size}`;
};

const transcriptBlock = (transcript: string | null | undefined) => {
  if (!transcript?.trim()) {
    return [];
  }
  const text = transcript.trim();
  return [
    "",
    message("card.transcript"),
    text.length > TRANSCRIPT_PREVIEW_CHARS
      ? `${text.slice(0, TRANSCRIPT_PREVIEW_CHARS)}… ${message("card.fullTextWithJson")}`
      : text,
  ];
};

const SAVED_AGAIN_AFTER_MS = 60_000;

const savedAgainLine = (card: { createdAt: number; savedAt?: number }) =>
  card.savedAt !== undefined &&
  card.savedAt - card.createdAt > SAVED_AGAIN_AFTER_MS
    ? message("card.savedAgain", { when: new Date(card.savedAt).toISOString() })
    : null;

export const formatCreated = (result: {
  appUrl: string;
  cardId: string;
  resaved?: boolean;
  wasArchived?: boolean;
}) =>
  result.resaved
    ? `${message(result.wasArchived ? "card.resavedFromArchive" : "card.resaved")}: ${result.cardId}  ${result.appUrl}`
    : `${result.cardId}  ${result.appUrl}`;

type DetailField =
  | "aiTags"
  | "colors"
  | "created"
  | "done"
  | "favorite"
  | "from"
  | "hidden"
  | "id"
  | "inTrash"
  | "notes"
  | "open"
  | "pinned"
  | "summary"
  | "tags"
  | "title"
  | "type"
  | "updated"
  | "url";

const field = (name: DetailField, value: string) =>
  `${message(`card.field.${name}`)}: ${value}`;

export const formatDetail = (card: Card) =>
  [
    field("id", card.id),
    field("type", card.type),
    card.metadataTitle ? field("title", card.metadataTitle) : null,
    field("created", new Date(card.createdAt).toISOString()),
    savedAgainLine(card),
    field("updated", new Date(card.updatedAt).toISOString()),
    card.isFavorited ? field("favorite", message("card.yes")) : null,
    card.isPinned ? field("pinned", message("card.yes")) : null,
    card.completedAt
      ? field("done", new Date(card.completedAt).toISOString())
      : null,
    card.isHidden ? field("hidden", message("card.hiddenYes")) : null,
    card.isDeleted ? field("inTrash", message("card.yes")) : null,
    card.url ? field("url", card.url) : null,
    card.sourceUrl
      ? field(
          "from",
          card.sourceTitle
            ? `${card.sourceTitle} <${card.sourceUrl}>`
            : card.sourceUrl
        )
      : null,
    card.linkPrice
      ? `${message("card.field.price")}: ${formatLinkPrice(
          {
            amount: card.linkPrice.amount,
            currency: card.linkPrice.currency ?? undefined,
          },
          "en-US"
        )}`
      : null,
    fileLine(card),
    card.notes ? field("notes", card.notes) : null,
    card.tags.length ? field("tags", card.tags.join(", ")) : null,
    card.aiTags.length ? field("aiTags", card.aiTags.join(", ")) : null,
    card.colors.length
      ? field("colors", card.colors.map((color) => color.hex).join(" "))
      : null,
    card.aiSummary ? field("summary", card.aiSummary) : null,
    field("open", card.appUrl),
    ...(card.content.trim() ? ["", card.content] : []),
    ...transcriptBlock(card.aiTranscript),
  ]
    .filter((line) => line !== null)
    .join("\n");

const linkLine = (link: CardLinkRef) =>
  link.missing
    ? `${link.id}  ${message("links.missing")}`
    : `${link.id}  ${(link.type ?? "").padEnd(8)}  ${link.title ?? ""}`.trimEnd();

export const formatCardLinks = (links: CardLinks) => {
  if (links.links.length === 0 && links.backlinks.length === 0) {
    return message("links.none");
  }
  const section = (title: string, items: CardLinkRef[], truncated: boolean) =>
    items.length === 0
      ? []
      : [
          title,
          ...items.map(linkLine),
          ...(truncated ? [message("links.more")] : []),
        ];
  const links_ = section(
    message("links.links"),
    links.links,
    links.linksTruncated
  );
  const backlinks = section(
    message("links.linkedFrom"),
    links.backlinks,
    links.backlinksTruncated
  );
  return [
    ...links_,
    ...(links_.length && backlinks.length ? [""] : []),
    ...backlinks,
  ].join("\n");
};
