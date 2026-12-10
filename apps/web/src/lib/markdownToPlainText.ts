import {
  mayHaveCardLinks,
  replaceCardLinkTokens,
} from "@teak/shared/cardLinks";
import {
  decodeEntities,
  lexMarkdown,
  plainText,
} from "@teak/shared/markdownTokens";
import { truncateCodePoints } from "@teak/shared/utils/codePoints";
import { trimTrailingUrlPunctuation } from "@teak/shared/utils/linkDetection";
import type { Token, Tokens } from "marked";

const MAX_PREVIEW_LENGTH = 500;
/** Text this far past `maxLength` shows the read window was enough. */
const WINDOW_MARGIN = 256;
/** Characters a card link's title escapes, so it reads as typed. */
const MARKDOWN_PUNCTUATION = /[\\`*_{}[\]()#+\-.!~|<>&]/g;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/g;
/** A run of `#` an import left mid-line, as in `# AGENTS.md ## Overview`. */
const MID_LINE_HEADING = /\s+#{1,6}\s+/g;
/** Text that already ends a sentence, past any closing emphasis. */
const ENDS_SENTENCE = /(?:[.!?…:;。！？]|\p{Extended_Pictographic})$/u;

/** One block's text; a heading or list item reads as its own sentence. */
interface Line {
  block: boolean;
  text: string;
}

const cellText = (cell: Tokens.TableCell) =>
  plainText(cell.tokens, true).trim();

/** A table's cells joined by ` · `, its rows by ` / `. */
const tableText = (table: Tokens.Table) =>
  [table.header, ...table.rows]
    .map((row) => row.map(cellText).filter(Boolean).join(" · "))
    .filter(Boolean)
    .join(" / ");

function blockLines(tokens: readonly Token[], lines: Line[] = []): Line[] {
  for (const token of tokens) {
    switch (token.type) {
      case "heading":
        lines.push({
          block: true,
          text: plainText(token.tokens, true).replace(MID_LINE_HEADING, " "),
        });
        break;
      case "list":
        for (const item of (token as Tokens.List).items) {
          for (const line of blockLines(item.tokens)) {
            lines.push({ block: true, text: line.text });
          }
        }
        break;
      case "blockquote":
      case "footnoteDef":
        blockLines((token as Tokens.Generic).tokens ?? [], lines);
        break;
      case "table":
        lines.push({ block: false, text: tableText(token as Tokens.Table) });
        break;
      case "code":
        lines.push({ block: false, text: token.text });
        break;
      case "html":
        lines.push({
          block: false,
          text: decodeEntities(
            token.text.replace(HTML_COMMENT, " ").replace(HTML_TAG, " ")
          ),
        });
        break;
      case "paragraph":
      case "text":
        lines.push({
          block: false,
          text: token.tokens
            ? plainText(token.tokens, true)
            : decodeEntities(token.text),
        });
        break;
      default:
        // space, hr, def and the like show nothing.
        break;
    }
  }
  return lines;
}

const endsSentence = (text: string) =>
  ENDS_SENTENCE.test(text.replace(/[\s*_~`]+$/, ""));

/**
 * The blocks as one line of text. Lines of a paragraph join with a space, as
 * Markdown wraps them; a heading or list item is its own sentence, so
 * `## Save anything` then `- Paste a link` reads "Save anything. Paste a
 * link" rather than running together.
 */
function joinLines(lines: readonly Line[]): string {
  const filled = lines.filter((line) => line.text.trim());
  return filled
    .map((line, index) => {
      const next = filled[index + 1];
      if (!(next && (line.block || next.block)) || endsSentence(line.text)) {
        return line.text;
      }
      return `${line.text.trimEnd()}.`;
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** `[[Title|teak:<id>]]` card links as their titles, kept literal. */
const withCardLinkTitles = (source: string) =>
  mayHaveCardLinks(source)
    ? replaceCardLinkTokens(source, (title) =>
        title.replace(MARKDOWN_PUNCTUATION, "\\$&")
      )
    : source;

const withoutLoneHighSurrogate = (text: string): string => {
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd8_00 && last <= 0xdb_ff ? text.slice(0, -1) : text;
};

/**
 * A note's Markdown as one line of plain text, cut to `maxLength`: the words
 * of its blocks from Teak's one Markdown parse (`@teak/shared/markdownTokens`),
 * with images as their alt text and tables as cells. The source is read in a
 * window that grows until its text is well past `maxLength`, so markup the
 * window's end splits never shows.
 */
export function markdownToPlainText(
  input?: string | null,
  { maxLength = MAX_PREVIEW_LENGTH }: { maxLength?: number } = {}
): string {
  if (!input) {
    return "";
  }
  let windowLength = 8 * maxLength + 1024;
  let text = "";
  while (true) {
    const window = input.slice(0, windowLength);
    text = joinLines(blockLines(lexMarkdown(withCardLinkTitles(window))));
    if (
      window.length === input.length ||
      text.length >= maxLength * 2 + WINDOW_MARGIN
    ) {
      break;
    }
    windowLength *= 2;
  }
  return withoutLoneHighSurrogate(text.slice(0, maxLength)).trimEnd();
}

/** Whether the Markdown opens with a table, as its first two lines. */
export const startsWithTable = (markdown: string): boolean =>
  lexMarkdown(markdown.trim().split(/\r?\n/, 2).join("\n"))[0]?.type ===
  "table";

const URL_IN_TEXT = /https?:\/\/\S+/g;
const EMPTY_BRACKETS = /[([{<]\s*[)\]}>]/g;
const SPACE_BEFORE_PUNCTUATION = /\s+([.,;:!?…])/g;
const LEADING_PUNCTUATION = /^[\s.,;:!?\-–—]+/;
const DANGLING_SEPARATOR = /[\s,;:\-–—]+([.!?…]*)$/;
const HAS_WORDS = /[\p{L}\p{N}\p{So}\p{Extended_Pictographic}]/u;
// Read this far past the note's limit, so a long URL the note starts with
// can't use up the whole preview before it is removed.
const URL_ALLOWANCE = 4096;

/**
 * The words a person saved with a link, as plain text without its URLs:
 * `Read this (https://x.com/a) later` reads `Read this later`. Nothing when
 * the note is only the URL, or only repeats the link's title, as an import
 * that saves the title as the note does.
 */
export function linkNoteText(
  content: string | null | undefined,
  { maxLength, title }: { maxLength?: number; title?: string } = {}
): string | undefined {
  const limit = maxLength ?? MAX_PREVIEW_LENGTH;
  const plain = markdownToPlainText(content, {
    maxLength: limit + URL_ALLOWANCE,
  });
  if (!plain) {
    return;
  }
  const text = plain
    .replace(
      URL_IN_TEXT,
      (url) => ` ${url.slice(trimTrailingUrlPunctuation(url).length)}`
    )
    .replace(EMPTY_BRACKETS, " ")
    .replace(/\s+/g, " ")
    .replace(SPACE_BEFORE_PUNCTUATION, "$1")
    .trim()
    .replace(LEADING_PUNCTUATION, "")
    .replace(DANGLING_SEPARATOR, "$1");
  if (!HAS_WORDS.test(text)) {
    return;
  }
  const comparable = (value: string) =>
    value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  if (title && comparable(title) === comparable(text)) {
    return;
  }
  return truncateCodePoints(text, limit).trimEnd();
}
