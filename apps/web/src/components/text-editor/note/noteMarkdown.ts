import {
  CARD_LINK_PATTERN,
  formatCardLinkToken,
} from "@teak/shared/cards/cardLinks";
import {
  MARKDOWN_CONTENT_MAX_BYTES,
  markdownContentByteLength,
} from "@teak/shared/text/markdown";
import {
  type CardLinkToken,
  decodeEntities,
  lexNote,
  type Token,
  type Tokens,
} from "@teak/shared/text/markdownTokens";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import {
  type Block,
  type Blocks,
  type CardPill,
  type Group,
  type Inline,
  isGroup,
  isLeaf,
  isList,
  joinInline,
  type Leaf,
  type Link,
  leavesOf,
  type Marks,
  NO_MARKS,
  newId,
  PILL_CHARACTER,
  type Point,
  paragraph,
  sameBlocks,
  sameMarks,
  text,
  type TextRun,
  textOf,
  withLink,
  withMark,
} from "./note";

/**
 * A note's Markdown as blocks to edit, and back. What the editor has no block
 * for (pictures, HTML, footnotes, tables with aligned columns) makes the
 * whole note literal: edited as its own Markdown, never changed on the way.
 */

// Reading

/** Set once a part of the note has no block to hold it. */
interface Reading {
  refused: boolean;
}

const TAGS: Record<string, "bold" | "italic" | "strike"> = {
  del: "strike",
  em: "italic",
  strong: "bold",
};
const TAG = /^<(\/?)(strong|em|del)>$/u;

const linkOf = (token: Tokens.Link): Link => {
  const bare = token.raw === token.text || token.raw === token.href;
  return {
    ...(bare ? { bare: token.raw } : {}),
    href: token.href,
    title: token.title || null,
  };
};

const readInline = (
  tokens: readonly Token[] | undefined,
  outer: Marks,
  reading: Reading
): readonly Inline[] => {
  let marks = outer;
  const parts: (readonly Inline[])[] = [];
  const inside = (token: Token, next: Marks) =>
    parts.push(readInline((token as Tokens.Generic).tokens, next, reading));
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "text":
        if (token.tokens) {
          inside(token, marks);
        } else {
          parts.push([text(decodeEntities(token.text), marks)]);
        }
        break;
      case "escape":
        parts.push([text(token.text, marks)]);
        break;
      case "footnoteRef":
        parts.push([text(token.raw, marks)]);
        break;
      case "strong":
        inside(token, withMark(marks, "bold", true));
        break;
      case "em":
        inside(token, withMark(marks, "italic", true));
        break;
      case "del":
        inside(token, withMark(marks, "strike", true));
        break;
      case "codespan":
        parts.push([text(token.text, withMark(marks, "code", true))]);
        break;
      case "br":
        parts.push([{ marks, type: "break" }]);
        break;
      case "cardLink": {
        const { cardId, title } = token as CardLinkToken;
        parts.push([{ cardId, marks, title, type: "card" }]);
        break;
      }
      case "link": {
        const link = token as Tokens.Link;
        if (isSafeExternalUrl(link.href)) {
          inside(link, withLink(marks, linkOf(link)));
        } else if (link.raw === link.text) {
          // An email address, which is a link only where it is shown.
          parts.push([text(link.raw, marks)]);
        } else {
          reading.refused = true;
        }
        break;
      }
      case "html": {
        // The tags `writeInline` falls back to.
        const tag = TAG.exec(token.raw);
        if (tag) {
          marks = withMark(marks, TAGS[tag[2]], !tag[1]);
        } else {
          reading.refused = true;
        }
        break;
      }
      default:
        reading.refused = true;
    }
  }
  if (!sameMarks(marks, outer)) {
    reading.refused = true;
  }
  return joinInline(...parts);
};

const cellsIn = (line: string) =>
  line
    .trim()
    .replace(/^\|/u, "")
    .replace(/(?<!\\)\|$/u, "")
    .split(/(?<!\\)\|/u).length;

const readTable = (table: Tokens.Table, reading: Reading): Group => {
  const lines = table.raw.split("\n").filter((line) => line.trim());
  if (
    table.align.some((align) => align !== null) ||
    lines.some((line) => cellsIn(line) !== table.header.length)
  ) {
    reading.refused = true;
  }
  const row = (cells: readonly Tokens.TableCell[], header: boolean): Group => ({
    children: cells.map((cell) => ({
      children: [paragraph(readInline(cell.tokens, NO_MARKS, reading))],
      header,
      id: newId(),
      type: "cell",
    })),
    id: newId(),
    type: "row",
  });
  return {
    children: [
      row(table.header, true),
      ...table.rows.map((cells) => row(cells, false)),
    ],
    id: newId(),
    type: "table",
  };
};

const BLANK_LINE_AT_END = /\n[ \t]*\n[ \t]*$/u;

/** A to-do with no text yet, which the parser reads as an item's text. */
const EMPTY_TASK = /^\[([ xX])\]\s*$/u;

const emptyTask = ({ tokens }: Tokens.ListItem) =>
  tokens[0]?.type === "text" || tokens[0]?.type === "paragraph"
    ? EMPTY_TASK.exec(tokens[0].text)
    : null;

const readItem = (item: Tokens.ListItem, reading: Reading): Group => {
  const empty = item.task ? null : emptyTask(item);
  const children = readBlocks(
    empty ? item.tokens.slice(1) : item.tokens,
    reading,
    "item"
  );
  // An item starts with a line of text, which may be empty.
  if (children[0]?.type !== "paragraph") {
    children.unshift(paragraph());
  }
  return {
    children,
    id: newId(),
    type: "item",
    ...(item.task || empty
      ? { checked: empty ? empty[1] !== " " : Boolean(item.checked) }
      : {}),
  };
};

const readList = (list: Tokens.List, reading: Reading): Group => {
  const { items } = list;
  const isTask = (item: Tokens.ListItem) =>
    item.task || emptyTask(item) !== null;
  const tasks = items.some(isTask);
  if (tasks && (list.ordered || !items.every(isTask))) {
    reading.refused = true;
  }
  return {
    children: items.map((item) => readItem(item, reading)),
    id: newId(),
    ...(items.slice(0, -1).some(({ raw }) => BLANK_LINE_AT_END.test(raw))
      ? { spaced: true }
      : {}),
    ...(list.ordered
      ? { start: Number(list.start), type: "orderedList" }
      : { type: tasks ? "taskList" : "bulletList" }),
  };
};

const EMPTY_LINE = /^(?:&nbsp;|\u00A0)?$/u;

const readBlock = (
  token: Token,
  reading: Reading,
  nested: boolean
): Block | null => {
  switch (token.type) {
    case "checkbox":
      return null;
    case "paragraph":
    case "text": {
      const tokens = (
        token.tokens ?? [{ ...token, tokens: undefined } as Token]
      ).filter(({ type }) => type !== "checkbox");
      const isEmpty =
        tokens.length === 1 && EMPTY_LINE.test(tokens[0].raw.trim());
      return paragraph(isEmpty ? [] : readInline(tokens, NO_MARKS, reading));
    }
    case "heading":
      return {
        id: newId(),
        inline: readInline(token.tokens, NO_MARKS, reading),
        level: token.depth,
        type: "heading",
      };
    case "code":
      return {
        id: newId(),
        // The parser leaves one line break too many after a blank last line.
        inline: joinInline([text(token.text.replace(/\n$/u, ""))]),
        language: token.lang || null,
        type: "code",
      };
    case "hr":
      return { id: newId(), type: "divider" };
    case "blockquote": {
      const children = readBlocks(token.tokens ?? [], reading, "quote");
      return {
        children: children.length > 0 ? children : [paragraph()],
        id: newId(),
        type: "quote",
      };
    }
    case "list":
      return readList(token as Tokens.List, reading);
    case "table":
      if (nested) {
        reading.refused = true;
      }
      return readTable(token as Tokens.Table, reading);
    default:
      reading.refused = true;
      return null;
  }
};

const LINE_ENDS = /\n[ \t\n]*$/u;
const lineBreaksIn = (value: string) => value.split("\n").length - 1;

/** Blank lines past the one between two blocks are empty paragraphs. */
const readBlocks = (
  tokens: readonly Token[],
  reading: Reading,
  holder: "item" | "note" | "quote" = "note"
): Block[] => {
  const blocks: Block[] = [];
  let breaks = 0;
  const addEmptyLines = (count: number) => {
    for (let line = 0; line < count; line += 1) {
      blocks.push(paragraph());
    }
  };
  for (const token of tokens) {
    if (token.type === "space") {
      breaks += lineBreaksIn(token.raw);
      continue;
    }
    const block = readBlock(token, reading, holder !== "note");
    if (!block) {
      continue;
    }
    const lines = Math.floor(breaks / 2);
    addEmptyLines(blocks.length > 0 ? lines - 1 : lines);
    blocks.push(block);
    breaks = lineBreaksIn(LINE_ENDS.exec(token.raw)?.[0] ?? "");
  }
  if (holder !== "item") {
    addEmptyLines(Math.floor(breaks / 2));
  }
  return blocks;
};

/** A note's own settings, which start at its first line. */
const FRONTMATTER = /^---\r?\n(?![ \t]*(?:\r?\n|$))/u;

/** The note's blocks, or null for one the editor can't hold unchanged. */
const readNote = (source: string): Blocks | null => {
  if (FRONTMATTER.test(source)) {
    return null;
  }
  if (!source.trim()) {
    return [paragraph()];
  }
  const reading: Reading = { refused: false };
  const blocks = readBlocks(lexNote(source), reading);
  return reading.refused || blocks.length === 0 ? null : blocks;
};

// Writing

/**
 * Only what Markdown would misread is escaped: an `&` that would start an
 * entity, a `<` that would start a tag, and a `>` that would start a quote.
 */
export const escapeMarkdownText = (value: string): string =>
  value
    .replace(/([\\`*_[\]~])/gu, "\\$1")
    .replace(/&(?=#?[\da-z]+;)/giu, "&amp;")
    .replace(/<(?=[!/?a-z])/giu, "\\<")
    .replace(/(^|\n)( {0,3})>/gu, "$1$2\\>");

/** Text at the start of a line that would start a block instead. */
const escapeLine = (line: string, index: number): string => {
  const escaped = line
    .replace(/^( {0,3})(#{1,6}|[-+])(?=[ \t]|$)/u, "$1\\$2")
    .replace(/^( {0,3}\d{1,9})([.)])(?=[ \t]|$)/u, "$1\\$2")
    .replace(/^( {0,3})(-[- \t]*)$/u, "$1\\$2");
  if (index === 0) {
    return escaped
      .replace(/^ {4}/u, "&nbsp;   ")
      .replace(/^( {0,3})\t/u, "$1&#9;");
  }
  return escaped
    .replace(/^( {0,3})(-+|=+)(?=[ \t]*$)/u, "$1\\$2")
    .replace(/^([ \t]*)([|:]?[-:| \t]*-[-:| \t]*)$/u, "$1\\$2");
};

const escapeLines = (markdown: string) =>
  markdown.split("\n").map(escapeLine).join("\n");

export const cardLinkMarkdown = ({ cardId, title }: CardPill): string => {
  const token = `[[${title}|teak:${cardId}]]`;
  return CARD_LINK_PATTERN.exec(token)?.[0] === token
    ? token
    : formatCardLinkToken(title, cardId);
};

const BACKTICKS = /`+/gu;

const codeSpan = (value: string): string => {
  const runs = new Set(
    Array.from(value.matchAll(BACKTICKS), ([run]) => run.length)
  );
  let length = 1;
  while (runs.has(length)) {
    length += 1;
  }
  const fence = "`".repeat(length);
  const pad =
    value.startsWith("`") ||
    value.endsWith("`") ||
    (value.startsWith(" ") && value.endsWith(" ") && value.trim() !== "");
  return pad ? `${fence} ${value} ${fence}` : fence + value + fence;
};

type Delimited = "bold" | "italic" | "strike";
const DELIMITED = {
  bold: { sign: "**", tag: "strong" },
  italic: { sign: "*", tag: "em" },
  strike: { sign: "~~", tag: "del" },
} as const;
const DELIMITED_NAMES = Object.keys(DELIMITED) as Delimited[];

const isBlank = (part: Inline) =>
  part.type === "break" ||
  (part.type === "text" && !part.marks.code && !part.text.trim());

/**
 * Text cut where its outer spaces are. A mark can't start or end with a
 * space in Markdown, so spaces at either end of one lose it.
 */
const withoutOuterSpaces = (inline: readonly Inline[]): Inline[] => {
  const parts = inline.flatMap((part): readonly Inline[] => {
    if (part.type !== "text" || part.marks.code) {
      return [part];
    }
    const [, before, middle, after] =
      /^(\s*)([\s\S]*?)(\s*)$/u.exec(part.text) ?? [];
    return [before, middle, after]
      .filter(Boolean)
      .map((piece) => text(piece, part.marks));
  });
  for (const name of DELIMITED_NAMES) {
    const strip = (order: readonly number[]) => {
      let within = false;
      for (const index of order) {
        const part = parts[index];
        if (!part.marks[name]) {
          within = false;
        } else if (!within && isBlank(part)) {
          parts[index] = { ...part, marks: withMark(part.marks, name, false) };
        } else {
          within = true;
        }
      }
    };
    const order = parts.map((_, index) => index);
    strip(order);
    strip(order.reverse());
  }
  return parts;
};

const PUNCTUATION = /[\p{P}\p{S}\uFFFC]/u;
const SPACE = /\s/u;

/**
 * Whether a mark's sign between these two characters opens or closes one. The
 * parser takes an emoji outside for a letter, not for punctuation.
 */
const canFlank = (inner: string, outer: string) =>
  !PUNCTUATION.test(inner) ||
  !outer ||
  SPACE.test(outer) ||
  (outer.length === 1 && PUNCTUATION.test(outer));

const destination = (href: string) =>
  /[\s<>()\\]/u.test(href) ? `<${href.replace(/[<>\\]/gu, "\\$&")}>` : href;

const AFTER_BARE_LINK = /^(?:$|[\s*~)])/u;
const BEFORE_BARE_LINK = /(?:^|[\s(*~])$/u;

interface OpenMark {
  readonly close: string;
  /** The part after the last one that has it. */
  readonly end: number;
  readonly name: Delimited | "link";
}

/** The part after the last one from `start` on that `shares` the mark. */
const runEnd = (
  parts: readonly Inline[],
  start: number,
  shares: (marks: Marks) => boolean
) => {
  let end = start;
  while (end < parts.length && shares(parts[end].marks)) {
    end += 1;
  }
  return end;
};

const sameTarget = (left: Link, right: Link | undefined) =>
  left.href === right?.href && left.title === right.title;

const ADDRESS = /(https?:\/\/|www\.)[^\s<]+/giu;

/**
 * Text with its web addresses as typed, since the parser takes one to the
 * letter, escapes and all. An address it would read any other way is written
 * so that it reads none there. `next` is the character after the text.
 */
const writeText = (value: string, next: string): string => {
  let written = "";
  let last = 0;
  for (const { 0: found, 1: scheme, index } of value.matchAll(ADDRESS)) {
    const end = index + found.length;
    const [read] = lexNote(found) as Tokens.Paragraph[];
    const isKept =
      !/[*\\`~]|\]\(|&#?[\da-z]+;/iu.test(found) &&
      /^(?:$|\s)/u.test(value.slice(end) || next) &&
      read.tokens.every(({ raw, type }) =>
        type === "link" ? raw.startsWith(scheme) : type === "text"
      );
    written += escapeMarkdownText(value.slice(last, index)).replace(
      /<$/u,
      "\\<"
    );
    written += isKept
      ? found
      : escapeMarkdownText(found).replace(/(?=:\/\/|(?<=www)\.)/giu, "\\");
    last = end;
  }
  return written + escapeMarkdownText(value.slice(last));
};

const writePart = (part: CardPill | TextRun, next: string) => {
  if (part.type === "card") {
    return cardLinkMarkdown(part);
  }
  if (part.marks.code) {
    return codeSpan(part.text);
  }
  return part.marks.link
    ? escapeMarkdownText(part.text)
    : writeText(part.text, next);
};

const HARD_BREAK = "  \n";

/** `tagged` writes marks as HTML tags, which work beside any character. */
const inlineMarkdown = (
  inline: readonly Inline[],
  lineBreak: string,
  tagged: boolean
): string => {
  const parts = withoutOuterSpaces(inline);
  const whole = textOf(parts);
  const starts = [0];
  for (const part of parts) {
    const length = part.type === "text" ? part.text.length : 1;
    starts.push((starts.at(-1) ?? 0) + length);
  }
  const open: OpenMark[] = [];
  let line = "";

  /** The character a mark's sign would stand against inside it. */
  const edge = (index: number, last: boolean, of?: Delimited) => {
    const part = parts[index];
    if (part.type !== "text") {
      return part.type === "card" ? PILL_CHARACTER : " ";
    }
    const beside = parts[last ? index + 1 : index - 1]?.marks;
    const endsHere = (name: Delimited) =>
      name !== of && part.marks[name] && !beside?.[name];
    const { link } = part.marks;
    const linkEndsHere = link && !sameTarget(link, beside?.link);
    if (
      part.marks.code ||
      linkEndsHere ||
      (of && DELIMITED_NAMES.some(endsHere))
    ) {
      return "`";
    }
    const characters = Array.from(
      last ? part.text.slice(-2) : part.text.slice(0, 2)
    );
    return (last ? characters.at(-1) : characters[0]) ?? "";
  };

  const signs = (
    name: Delimited,
    index: number,
    end: number,
    tags: boolean
  ) => {
    const { sign, tag } = DELIMITED[name];
    return !(tags || tagged) &&
      canFlank(
        edge(index, false, name),
        index > 0 ? edge(index - 1, true) : ""
      ) &&
      canFlank(
        edge(end - 1, true, name),
        end < parts.length ? edge(end, false) : ""
      )
      ? { close: sign, opened: sign }
      : { close: `</${tag}>`, opened: `<${tag}>` };
  };

  const openAt = (index: number, reopening: boolean) => {
    const { marks } = parts[index];
    const isOpen = (name: OpenMark["name"]) =>
      open.some((mark) => mark.name === name);
    const wanted: { end: number; name: OpenMark["name"] }[] =
      DELIMITED_NAMES.filter((name) => marks[name] && !isOpen(name)).map(
        (name) => ({
          end: runEnd(parts, index, (other) => Boolean(other[name])),
          name,
        })
      );
    const { link } = marks;
    if (link && !isOpen("link")) {
      const end = runEnd(parts, index, (other) => sameTarget(link, other.link));
      wanted.push({ end, name: "link" });
    }
    wanted.sort((left, right) => right.end - left.end);
    for (const { end, name } of wanted) {
      if (name !== "link") {
        const { close, opened } = signs(name, index, end, reopening);
        line += opened;
        open.push({ close, end, name });
      } else if (link) {
        // "!" before a link would make it a picture.
        line = line.replace(/(?<!\\)!$/u, "\\!");
        line += "[";
        const title = link.title
          ? ` "${link.title.replace(/["\\]/gu, "\\$&")}"`
          : "";
        open.push({ close: `](${destination(link.href)}${title})`, end, name });
      }
    }
  };

  const isBare = (part: Inline, index: number): part is TextRun =>
    part.type === "text" &&
    !part.marks.code &&
    part.marks.link?.bare === part.text &&
    !open.some(({ name }) => name === "link") &&
    !sameTarget(part.marks.link, parts[index + 1]?.marks.link) &&
    BEFORE_BARE_LINK.test(line) &&
    AFTER_BARE_LINK.test(whole.slice(starts[index + 1], starts[index + 1] + 1));

  parts.forEach((part, index) => {
    let closed = false;
    while (open.some(({ end }) => end <= index)) {
      line += open.pop()?.close ?? "";
      closed = true;
    }
    if (isBare(part, index)) {
      const { link: _, ...marks } = part.marks;
      if (
        DELIMITED_NAMES.every(
          (name) => !marks[name] || open.some((mark) => mark.name === name)
        )
      ) {
        line += part.text;
        return;
      }
    }
    if (!isBlank(part)) {
      openAt(index, closed);
    } else if (part.marks.link && part.type === "text") {
      openAt(index, true);
    }
    if (part.type !== "break") {
      line += writePart(part, whole.charAt(starts[index + 1]));
    } else if (lineBreak === " ") {
      line += lineBreak;
    } else {
      // Two spaces on a line of their own would be a blank line.
      line += /(?:^|\n)\s*$/u.test(line) ? "\\\n" : lineBreak;
    }
  });
  while (open.length > 0) {
    line += open.pop()?.close ?? "";
  }
  return line;
};

const words = (value: string) => value.replace(/\s+/gu, " ").trim();

/** The line as Markdown can hold it, to compare two by. */
const comparable = (inline: readonly Inline[]): Leaf => {
  const parts = joinInline(
    withoutOuterSpaces(inline).map((part) =>
      part.type === "break" ? text(" ") : part
    )
  ).map((part) =>
    part.type === "text"
      ? { ...part, text: part.text.replace(/\s+/gu, " ") }
      : part
  );
  const last = parts.length - 1;
  return paragraph(
    joinInline(
      parts.map((part, index) => {
        if (part.type !== "text" || part.marks.code) {
          return part;
        }
        const start = index === 0 ? part.text.trimStart() : part.text;
        return text(index === last ? start.trimEnd() : start, part.marks);
      })
    )
  );
};

/** How well a line's Markdown says what the line does. */
const readsAs = (
  written: string,
  inline: readonly Inline[]
): "no" | "same" | "words" => {
  const value = textOf(inline);
  if (
    written === value &&
    value.search(ADDRESS) < 0 &&
    inline.every(({ marks }) => sameMarks(marks, NO_MARKS))
  ) {
    return "same";
  }
  const reading: Reading = { refused: false };
  const [line, ...others] = readBlocks(
    lexNote(escapeLines(written.trim())),
    reading
  );
  if (reading.refused || others.length > 0 || !(line && isLeaf(line))) {
    return "no";
  }
  if (words(textOf(line.inline)) !== words(value)) {
    return "no";
  }
  return sameBlocks([comparable(line.inline)], [comparable(inline)])
    ? "same"
    : "words";
};

const writtenLines = new WeakMap<readonly Inline[], Map<string, string>>();

/**
 * A line's Markdown. Signs in an unlucky place can read as something else,
 * so it is read back: failing that its marks are tags, and failing that they
 * go, since the words matter more.
 */
const writeInline = (
  inline: readonly Inline[],
  lineBreak = HARD_BREAK
): string => {
  const known = writtenLines.get(inline)?.get(lineBreak);
  if (known !== undefined) {
    return known;
  }
  const write = () => {
    const signs = inlineMarkdown(inline, lineBreak, false);
    if (!words(textOf(inline))) {
      return signs;
    }
    const asSigns = readsAs(signs, inline);
    if (asSigns === "same") {
      return signs;
    }
    const tags = inlineMarkdown(inline, lineBreak, true);
    const asTags = readsAs(tags, inline);
    if (asTags === "same" || (asTags === "words" && asSigns === "no")) {
      return tags;
    }
    if (asSigns === "words") {
      return signs;
    }
    const plain = inline.map((part) =>
      part.type === "text" ? { ...part, marks: NO_MARKS } : part
    );
    return inlineMarkdown(joinInline(plain), lineBreak, false);
  };
  const written = write();
  const lines = writtenLines.get(inline) ?? new Map<string, string>();
  writtenLines.set(inline, lines.set(lineBreak, written));
  return written;
};

const CLOSING_SIGNS = /(^|[ \t])(#+[ \t]*)$/u;

const fencedCode = ({ inline, language }: Leaf): string => {
  const source = textOf(inline);
  const longest = Math.max(
    2,
    ...Array.from(source.matchAll(BACKTICKS), ([run]) => run.length)
  );
  const fence = "`".repeat(longest + 1);
  return `${fence}${language ?? ""}\n${source}\n${fence}`;
};

const writeLeaf = (leaf: Leaf): string => {
  switch (leaf.type) {
    case "literal":
      return textOf(leaf.inline);
    case "code":
      return fencedCode(leaf);
    case "heading": {
      const title = writeInline(leaf.inline, " ")
        .replace(/\n/gu, " ")
        .replace(CLOSING_SIGNS, "$1\\$2");
      return `${"#".repeat(leaf.level ?? 1)} ${title}`;
    }
    default: {
      const last = leaf.inline.findLastIndex(({ type }) => type !== "break");
      return escapeLines(writeInline(leaf.inline.slice(0, last + 1)));
    }
  }
};

const writeTable = (table: Group): string => {
  const rows = table.children.filter(isGroup).map((row) =>
    row.children.filter(isGroup).map((cell) =>
      writeInline(
        leavesOf(cell.children).flatMap(({ inline }) => inline),
        " "
      )
        .replace(/\s+/gu, " ")
        .trim()
        .replace(/\\.|\|/gu, (match) => (match === "|" ? "\\|" : match))
    )
  );
  const widths = rows[0].map((_, column) =>
    Math.max(3, ...rows.map((row) => row[column]?.length ?? 0))
  );
  const line = (cells: readonly string[]) =>
    `| ${widths.map((width, column) => (cells[column] ?? "").padEnd(width)).join(" | ")} |`;
  const [head, ...body] = rows;
  return [
    line(head),
    line(widths.map((width) => "-".repeat(width))),
    ...body.map(line),
  ].join("\n");
};

const indented = (markdown: string, width: number, firstToo: boolean) =>
  markdown
    .split("\n")
    .map((line, index) =>
      line && (firstToo || index > 0) ? " ".repeat(width) + line : line
    )
    .join("\n");

/** What would be read as part of the line above it. */
const needsBlankLine = (block: Block) =>
  block.type === "paragraph" ||
  block.type === "divider" ||
  (isList(block) &&
    (block.type === "orderedList" && block.start !== 1
      ? true
      : leavesOf(block.children)[0]?.inline.length === 0));

const writeItem = (item: Group, marker: string, spaced: boolean): string => {
  const width = item.checked === undefined ? marker.length : 2;
  const [first, ...rest] = item.children;
  const blocks = writeEach(rest);
  const startsEmpty = isEmptyParagraph(first) && rest.length > 0;
  if (
    startsEmpty &&
    item.checked === undefined &&
    !["divider", "paragraph"].includes(rest[0].type)
  ) {
    // Nothing before the block inside: it starts on the item's own line.
    return (
      marker +
      blocks
        .map((block, index) => indented(block, width, index > 0))
        .join("\n\n")
    );
  }
  const line = first && !startsEmpty ? writeBlock(first) : "";
  let written =
    marker + (startsEmpty ? "&nbsp;" : indented(line, width, false));
  rest.forEach((block, index) => {
    const gap = spaced || needsBlankLine(block) ? "\n\n" : "\n";
    written += gap + indented(blocks[index], width, true);
  });
  return written;
};

const writeList = (list: Group, other: boolean): string => {
  const spaced = Boolean(list.spaced);
  return list.children
    .filter(isGroup)
    .map((item, index) => {
      if (list.type === "orderedList") {
        const number = (list.start ?? 1) + index;
        return writeItem(item, `${number}${other ? ")" : "."} `, spaced);
      }
      const bullet = other ? "* " : "- ";
      const box = item.checked ? "[x] " : "[ ] ";
      return writeItem(
        item,
        item.checked === undefined ? bullet : bullet + box,
        spaced
      );
    })
    .join(spaced ? "\n\n" : "\n");
};

const written = new WeakMap<Block, string>();

const writeBlock = (block: Block, other = false): string => {
  const known = other ? undefined : written.get(block);
  if (known !== undefined) {
    return known;
  }
  let markdown: string;
  if (isLeaf(block)) {
    markdown = writeLeaf(block);
  } else if (!isGroup(block)) {
    markdown = "---";
  } else if (isList(block)) {
    markdown = writeList(block, other);
  } else if (block.type === "table") {
    markdown = writeTable(block);
  } else {
    markdown = writeBlocks(block.children)
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
  }
  if (!other) {
    written.set(block, markdown);
  }
  return markdown;
};

const isEmptyParagraph = (block: Block | undefined) =>
  block?.type === "paragraph" && isLeaf(block) && block.inline.length === 0;

/**
 * Each block's Markdown. A second empty paragraph in a row says it is one,
 * and a list right after another starts with another sign, or they'd be read
 * as one.
 */
const writeEach = (blocks: Blocks): string[] => {
  let other = false;
  let previous: Block | undefined;
  return blocks.map((block, index) => {
    if (isEmptyParagraph(block)) {
      return isEmptyParagraph(blocks[index - 1]) ? "&nbsp;" : "";
    }
    other =
      !other &&
      isList(block) &&
      isList(previous) &&
      (block.type === "orderedList") === (previous.type === "orderedList");
    previous = block;
    return writeBlock(block, other);
  });
};

const writeBlocks = (blocks: Blocks) => writeEach(blocks).join("\n\n");

const NOTHING = /^(?:&nbsp;|\s)*$/u;

/** The note's Markdown. */
export const noteMarkdown = (blocks: Blocks): string => {
  const markdown = writeBlocks(
    blocks.some((block) => isLeaf(block) && block.ghost)
      ? blocks.filter((block) => !(isLeaf(block) && block.ghost))
      : blocks
  );
  return NOTHING.test(markdown) ? "" : markdown;
};

// Opening

const literalNote = (source: string): Blocks => [
  { id: newId(), inline: joinInline([text(source)]), type: "literal" },
];

export const isLiteral = (blocks: Blocks) => blocks[0]?.type === "literal";

export const isWithinMarkdownLimit = (value: string): boolean =>
  // No character takes more than three bytes for each of its units.
  value.length * 3 <= MARKDOWN_CONTENT_MAX_BYTES ||
  markdownContentByteLength(value) <= MARKDOWN_CONTENT_MAX_BYTES;

/** The blocks to edit a note as; literal if they would change what it says. */
export const openNote = (source: string): Blocks => {
  if (!isWithinMarkdownLimit(source)) {
    return literalNote(source);
  }
  const blocks = readNote(source);
  const again = blocks && readNote(noteMarkdown(blocks));
  return again && sameBlocks(blocks, again) ? blocks : literalNote(source);
};

/** Whether two notes say the same, however each was written. */
export const hasSameMarkdownMeaning = (
  left: string,
  right: string
): boolean => {
  if (left === right) {
    return true;
  }
  const [one, other] = [readNote(left), readNote(right)];
  return one !== null && other !== null && sameBlocks(one, other);
};

/** In no note: Unicode keeps it for private use. */
const CARET = "\uE000";

/** Where a caret in the Markdown is in the blocks made from it. */
export const pointInNote = (
  blocks: Blocks,
  markdown: string,
  caret: number
): Point => {
  const leaves = leavesOf(blocks);
  const last = leaves.at(-1) as Leaf;
  const end = { leaf: last.id, offset: textOf(last.inline).length };
  if (caret >= markdown.length) {
    return end;
  }
  const marked = leavesOf(
    openNote(markdown.slice(0, caret) + CARET + markdown.slice(caret))
  );
  const at = marked.findIndex(({ inline }) => textOf(inline).includes(CARET));
  const leaf = leaves[at];
  return leaf
    ? {
        leaf: leaf.id,
        offset: Math.min(
          textOf(marked[at].inline).indexOf(CARET),
          textOf(leaf.inline).length
        ),
      }
    : end;
};
