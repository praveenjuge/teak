import {
  MARKDOWN_CONTENT_MAX_BYTES,
  markdownContentByteLength,
} from "@teak/shared/text/markdown";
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
import { Data, Result } from "effect";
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

/** Why the rich editor can't hold a note without changing it. */
class NotEditable extends Data.TaggedError("NotEditable")<{
  readonly reason:
    | "alignedTable"
    | "missingTokens"
    | "nestedTable"
    | "unevenTable"
    | "unsafeLink"
    | "unsupported";
}> {}

type Meaning = Result.Result<unknown[], NotEditable>;

const refused = (reason: NotEditable["reason"]) =>
  Result.fail(new NotEditable({ reason }));

const cellMeanings = (cells: readonly Tokens.TableCell[]): Meaning =>
  Result.all(cells.map((cell) => markdownMeaning(cell.tokens, true)));

const tableMeaning = (table: Tokens.Table, nested: boolean): Meaning =>
  Result.gen(function* () {
    if (nested) {
      return yield* refused("nestedTable");
    }
    if (table.align.some((align) => align !== null)) {
      return yield* refused("alignedTable");
    }
    const lines = table.raw.split("\n").filter((line) => line.trim());
    if (lines.some((line) => tableRowCellCount(line) !== table.header.length)) {
      return yield* refused("unevenTable");
    }
    return [
      "table",
      yield* cellMeanings(table.header),
      yield* Result.all(table.rows.map(cellMeanings)),
    ];
  });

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
  return encoded === text ? text : escapeMarkdownText(text);
};

const listMeaning = (list: Tokens.List): Meaning =>
  Result.gen(function* () {
    const items: unknown[] = [];
    for (const item of list.items) {
      items.push([
        item.task,
        item.checked ?? false,
        yield* markdownMeaning(item.tokens, true),
      ]);
    }
    return ["list", list.ordered, list.start, items];
  });

const tokenMeaning = (token: Token, nested: boolean): Meaning => {
  const one = (meaning: Meaning) => Result.map(meaning, (part) => [part]);
  const holding = (
    head: readonly unknown[],
    tokens: Token[] | undefined,
    inside = false
  ) =>
    Result.map(markdownMeaning(tokens, inside), (inner) => [[...head, inner]]);
  switch (token.type) {
    case "space":
    case "checkbox":
      return Result.succeed([]);
    case "paragraph":
    case "strong":
    case "em":
    case "del":
      return holding([token.type], token.tokens, nested);
    case "text":
      return token.tokens
        ? markdownMeaning(token.tokens, nested)
        : Result.succeed([["text", decodeHtmlEntities(token.text)]]);
    case "escape":
      return Result.succeed([["text", decodeHtmlEntities(token.text)]]);
    case "heading":
      return holding(["heading", token.depth], token.tokens);
    case "blockquote":
      return holding([token.type], token.tokens, true);
    case "table":
      return one(tableMeaning(token as Tokens.Table, nested));
    case "codespan":
      return Result.succeed([["codespan", token.text]]);
    case "code":
      return Result.succeed([["code", token.lang ?? "", token.text]]);
    case "br":
    case "hr":
      return Result.succeed([[token.type]]);
    case "link":
      return isSafeExternalUrl(token.href)
        ? holding(["link", token.href, token.title ?? ""], token.tokens)
        : refused("unsafeLink");
    case "list":
      return one(listMeaning(token as Tokens.List));
    default:
      return refused("unsupported");
  }
};

const markdownMeaning = (
  tokens: Token[] | undefined,
  nested = false
): Meaning =>
  Result.gen(function* () {
    if (!tokens) {
      return yield* refused("missingTokens");
    }
    const meaning: unknown[] = [];
    for (const token of tokens) {
      meaning.push(...(yield* tokenMeaning(token, nested)));
    }
    return joinText(meaning);
  });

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

function mustStayLiteral(source: string, tokens: TokensList): boolean {
  return (
    hasFrontmatter(source) ||
    hasFootnotes(source) ||
    hasReferenceLinks(tokens) ||
    Result.isFailure(markdownMeaning(tokens))
  );
}

// Marked can throw on what it can't read.
const sourceMeaning = (source: string) =>
  Result.flatMap(
    Result.try(() => lexer.lexer(source)),
    (tokens) => markdownMeaning(tokens)
  );

export function hasSameMarkdownMeaning(left: string, right: string): boolean {
  return Result.getOrElse(
    Result.gen(function* () {
      return (
        JSON.stringify(yield* sourceMeaning(left)) ===
        JSON.stringify(yield* sourceMeaning(right))
      );
    }),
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
