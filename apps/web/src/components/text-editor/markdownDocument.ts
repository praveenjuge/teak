import {
  MARKDOWN_CONTENT_MAX_BYTES,
  markdownContentByteLength,
} from "@teak/shared/markdown";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import {
  decodeHtmlEntities,
  getSchema,
  type JSONContent,
  Node,
} from "@tiptap/core";
import {
  renderTableToMarkdown,
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@tiptap/extension-table";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { Result } from "effect";
import { Marked, type Token, type Tokens, type TokensList } from "marked";
import { CardLinkNode } from "./CardLinkNode";
import { LiteralMarkdown } from "./LiteralMarkdown";

const TopLevelDocument = Node.create({
  name: "doc",
  topNode: true,
  content: "(block | topLevelBlock)+",
  renderMarkdown: (node, h) =>
    node.content ? h.renderChildren(node.content, "\n\n") : "",
});

export function documentExtensions({
  cardLinkNode = CardLinkNode,
}: {
  cardLinkNode?: typeof CardLinkNode;
} = {}) {
  return [
    StarterKit.configure({
      document: false,
      underline: false,
      trailingNode: false,
      link: {
        openOnClick: false,
        autolink: false,
        linkOnPaste: false,
        isAllowedUri: isSafeExternalUrl,
      },
    }),
    TopLevelDocument,
    LiteralMarkdown,
    TaskList,
    TaskItem.configure({ nested: true }),
    cardLinkNode,
    Table.extend({
      group: "topLevelBlock",
      // The block join already puts a blank line around the table.
      renderMarkdown: (node, h) => renderTableToMarkdown(node, h).trim(),
    }).configure({ resizable: false }),
    TableRow,
    // A GFM table row can't hold a line break, so each cell holds one
    // paragraph of inline content.
    TableHeader.extend({ content: "paragraph" }),
    TableCell.extend({ content: "paragraph" }),
  ];
}

const tableRowCellCount = (line: string) =>
  line
    .trim()
    .replace(/^\|/u, "")
    .replace(/(?<!\\)\|$/u, "")
    .split(/(?<!\\)\|/u).length;

function tableMeaning(table: Tokens.Table, nested: boolean): unknown[] {
  if (nested) {
    throw new Error("Nested table");
  }
  if (table.align.some((align) => align !== null)) {
    throw new Error("Aligned table");
  }
  const lines = table.raw.split("\n").filter((line) => line.trim());
  if (lines.some((line) => tableRowCellCount(line) !== table.header.length)) {
    throw new Error("Table that can't round-trip");
  }
  return [
    "table",
    table.header.map((cell) => markdownMeaning(cell.tokens, true)),
    table.rows.map((row) =>
      row.map((cell) => markdownMeaning(cell.tokens, true))
    ),
  ];
}

const lexer = new Marked({ gfm: true });
const extensions = documentExtensions();
const schema = getSchema(extensions);
export const markdownManager = new MarkdownManager({ extensions });

interface TextEncoding {
  encodeTextForMarkdown: (
    text: string,
    node: JSONContent,
    parentNode?: JSONContent
  ) => string;
}

const escapeInline = (text: string) => text.replace(/([\\`*_[\]~])/gu, "\\$1");

/**
 * Tiptap writes every `&`, `<` and `>` in a note's text as an HTML entity,
 * so "a > b" was saved as "a &gt; b" and read that way by every other
 * client. Only the ones Markdown would misread are escaped: an `&` that
 * would start an entity, a `<` that would start a tag, and a `>` that
 * would start a quote.
 */
export const escapeMarkdownText = (text: string): string =>
  escapeInline(text)
    .replace(/&(?=#?[\da-z]+;)/giu, "&amp;")
    .replace(/<(?=[!/?a-z])/giu, "\\<")
    .replace(/(^|\n)( {0,3})>/gu, "$1$2\\>");

const tiptapEncoding = markdownManager as unknown as TextEncoding;
const encodeTiptapText =
  tiptapEncoding.encodeTextForMarkdown.bind(markdownManager);
tiptapEncoding.encodeTextForMarkdown = (text, node, parentNode) => {
  const encoded = encodeTiptapText(text, node, parentNode);
  // Text in code comes back as it is, and stays so.
  return encoded === text ? text : escapeMarkdownText(text);
};

function markdownMeaning(
  tokens: Token[] | undefined,
  nested = false
): unknown[] {
  if (!tokens) {
    throw new Error("Missing Markdown tokens");
  }
  return joinText(
    tokens.flatMap((token): unknown[] => {
      switch (token.type) {
        case "space":
        case "checkbox":
          return [];
        case "paragraph":
          return [["paragraph", markdownMeaning(token.tokens, nested)]];
        case "text":
          return token.tokens
            ? markdownMeaning(token.tokens, nested)
            : [["text", decodeHtmlEntities(token.text)]];
        case "escape":
          return [["text", decodeHtmlEntities(token.text)]];
        case "heading":
          return [["heading", token.depth, markdownMeaning(token.tokens)]];
        case "strong":
        case "em":
        case "del":
          return [[token.type, markdownMeaning(token.tokens, nested)]];
        case "blockquote":
          return [[token.type, markdownMeaning(token.tokens, true)]];
        case "table":
          return [tableMeaning(token as Tokens.Table, nested)];
        case "codespan":
          return [["codespan", token.text]];
        case "code":
          return [["code", token.lang ?? "", token.text]];
        case "br":
        case "hr":
          return [[token.type]];
        case "link":
          if (!isSafeExternalUrl(token.href)) {
            throw new Error("Unsafe link");
          }
          return [
            [
              "link",
              token.href,
              token.title ?? "",
              markdownMeaning(token.tokens),
            ],
          ];
        case "list": {
          const list = token as Tokens.List;
          return [
            [
              "list",
              list.ordered,
              list.start,
              list.items.map((item) => [
                item.task,
                item.checked ?? false,
                markdownMeaning(item.tokens, true),
              ]),
            ],
          ];
        }
        default:
          throw new Error("Unsupported Markdown");
      }
    })
  );
}

/** Adjacent text reads as one, however it was escaped ("\\>" or "&gt;"). */
function joinText(meaning: unknown[]): unknown[] {
  const joined: unknown[] = [];
  for (const item of meaning) {
    const last = joined.at(-1);
    if (
      Array.isArray(item) &&
      item[0] === "text" &&
      Array.isArray(last) &&
      last[0] === "text"
    ) {
      joined[joined.length - 1] = ["text", `${last[1]}${item[1]}`];
    } else {
      joined.push(item);
    }
  }
  return joined;
}

const hasFrontmatter = (source: string) => /^---\r?\n/u.test(source);

// GFM footnotes, which the editor has no node for.
const hasFootnotes = (source: string) => /^ {0,3}\[\^[^\]]+\]:/mu.test(source);

const hasReferenceLinks = (tokens: TokensList) =>
  Object.keys(tokens.links).length > 0;

function hasUnsupportedSyntax(tokens: TokensList): boolean {
  return Result.isFailure(Result.try(() => markdownMeaning(tokens)));
}

function mustStayLiteral(source: string, tokens: TokensList): boolean {
  return (
    hasFrontmatter(source) ||
    hasFootnotes(source) ||
    hasReferenceLinks(tokens) ||
    hasUnsupportedSyntax(tokens)
  );
}

export function hasSameMarkdownMeaning(left: string, right: string): boolean {
  return Result.getOrElse(
    Result.try(
      () =>
        JSON.stringify(markdownMeaning(lexer.lexer(left))) ===
        JSON.stringify(markdownMeaning(lexer.lexer(right)))
    ),
    () => false
  );
}

export interface MarkdownDocument {
  document: JSONContent;
  literal: boolean;
}

export function prepareMarkdownDocument(source: string): MarkdownDocument {
  const literal: MarkdownDocument = {
    literal: true,
    document: {
      type: "doc",
      content: [
        {
          type: "literalMarkdown",
          content: source.length > 0 ? [{ type: "text", text: source }] : [],
        },
      ],
    },
  };
  if (markdownContentByteLength(source) > MARKDOWN_CONTENT_MAX_BYTES) {
    return literal;
  }
  if (!source.trim()) {
    return {
      literal: false,
      document: { type: "doc", content: [{ type: "paragraph" }] },
    };
  }
  return Result.getOrElse(
    Result.try(() => {
      if (mustStayLiteral(source, lexer.lexer(source))) {
        return literal;
      }
      const document = markdownManager.parse(source);
      schema.nodeFromJSON(document).check();
      if (
        !hasSameMarkdownMeaning(source, markdownManager.serialize(document))
      ) {
        return literal;
      }
      return { literal: false, document };
    }),
    () => literal
  );
}

export function isWithinMarkdownLimit(value: string): boolean {
  return markdownContentByteLength(value) <= MARKDOWN_CONTENT_MAX_BYTES;
}

export {
  type NoteCapture,
  noteCaptureSavedMessage,
  prepareNoteCapture,
} from "./noteCapture";
