import type { Token, Tokens } from "marked";
import { parseArticleImageToken } from "./article";
import {
  decodeEntities,
  type FootnoteDefToken,
  type FootnoteRefToken,
  footnoteDefinitions,
  footnoteKey,
  isSafeHref,
  isSafeSrc,
  lexMarkdown,
  plainText,
} from "./markdownTokens";
import {
  type CodeColors,
  HEADING_TAGS,
  type PreparedMarkdown,
  type PreparedNode,
} from "./preparedText";

/**
 * Markdown as nodes the apps draw (`PreparedNode`). Raw HTML is dropped (its
 * inner text stays), and a link is only kept over http, https, mailto or a
 * relative address.
 *
 * Highlights anchor to the text of these nodes, so what they say, and where
 * lines break between them, can't change under saved articles.
 */

const NEWLINE = "\n";
const WHITESPACE = /\s+/gu;

export type ColorCode = (language: string, code: string) => CodeColors;

interface Context {
  colorCode: ColorCode | undefined;
  definitions: Map<string, FootnoteDefToken>;
  footnoteOrder: string[];
  referenceCounts: Map<string, number>;
}

const footnoteId = (label: string) => encodeURIComponent(label.toLowerCase());

const footnoteReference = (
  token: FootnoteRefToken,
  context: Context
): PreparedNode => {
  const label = footnoteKey(token.label);
  if (!context.definitions.has(label)) {
    return `[^${token.label}]`;
  }
  let index = context.footnoteOrder.indexOf(label);
  if (index < 0) {
    index = context.footnoteOrder.push(label) - 1;
  }
  const nth = (context.referenceCounts.get(label) ?? 0) + 1;
  context.referenceCounts.set(label, nth);
  return { id: footnoteId(label), nth, number: index + 1, tag: "noteRef" };
};

const inlineToken = (token: Token, context: Context): PreparedNode[] => {
  switch (token.type) {
    case "text":
      return token.tokens
        ? inlineNodes(token.tokens, context)
        : [decodeEntities(token.text)];
    case "escape":
      return [token.text];
    case "strong":
    case "em":
    case "del":
      return [
        { children: inlineNodes(token.tokens, context), tag: token.type },
      ];
    case "codespan":
      return [{ children: [token.text], tag: "code" }];
    case "br":
      return [{ tag: "br" }, NEWLINE];
    case "link": {
      const children = inlineNodes(token.tokens, context);
      const { href } = token as Tokens.Link;
      return isSafeHref(href) ? [{ children, href, tag: "a" }] : children;
    }
    case "image": {
      const { href, text, title } = token as Tokens.Image;
      if (!isSafeSrc(href) && parseArticleImageToken(href) === null) {
        return [];
      }
      return [
        {
          alt: decodeEntities(text),
          src: href,
          tag: "img",
          title: title ?? null,
        },
      ];
    }
    // In a task with a paragraph of its own. Only the box: highlights anchor to
    // the text, which never had a space here.
    case "checkbox":
      return [{ checked: Boolean(token.checked), tag: "check" }];
    case "footnoteRef":
      return [footnoteReference(token as FootnoteRefToken, context)];
    case "html":
      return [];
    default:
      return typeof (token as Tokens.Generic).text === "string"
        ? [(token as Tokens.Generic).text]
        : [];
  }
};

const inlineNodes = (
  tokens: Token[] | undefined,
  context: Context
): PreparedNode[] =>
  (tokens ?? []).flatMap((token) => inlineToken(token, context));

const listItem = (item: Tokens.ListItem, context: Context): PreparedNode => {
  const parts = item.tokens.filter((token) => token.type !== "space");
  const children: PreparedNode[] = [];
  parts.forEach((part, index) => {
    if (part.type === "checkbox") {
      children.push(
        { checked: Boolean((part as Tokens.Checkbox).checked), tag: "check" },
        " "
      );
      return;
    }
    const isText = part.type === "text" || part.type === "paragraph";
    if (item.loose || !isText || index > 0) {
      children.push(NEWLINE);
    }
    children.push(
      ...(isText && !item.loose
        ? inlineNodes(part.tokens, context)
        : (blockToken(part, context) ?? []))
    );
  });
  const tail = parts.at(-1);
  if (
    item.loose ||
    (tail && tail.type !== "text" && tail.type !== "paragraph")
  ) {
    children.push(NEWLINE);
  }
  return { children, tag: "li", task: item.task };
};

const list = (token: Tokens.List, context: Context): PreparedNode => {
  const children = token.items
    .flatMap((item): PreparedNode[] => [NEWLINE, listItem(item, context)])
    .concat(NEWLINE);
  return token.ordered
    ? { children, start: Number(token.start), tag: "ol" }
    : { children, tag: "ul" };
};

const table = (token: Tokens.Table, context: Context): PreparedNode => {
  const row = (cells: Tokens.TableCell[]): PreparedNode => ({
    children: cells.map(({ align, header, tokens }) => ({
      align,
      children: inlineNodes(tokens, context),
      tag: header ? "th" : "td",
    })),
    tag: "tr",
  });
  const head: PreparedNode = { children: [row(token.header)], tag: "thead" };
  return {
    children:
      token.rows.length > 0
        ? [head, { children: token.rows.map(row), tag: "tbody" }]
        : [head],
    tag: "table",
  };
};

const codeBlock = (token: Tokens.Code, context: Context): PreparedNode => {
  const language = token.lang?.trim().split(WHITESPACE)[0] || null;
  const code = `${token.text}\n`;
  return {
    code,
    colors: language ? (context.colorCode?.(language, code) ?? null) : null,
    language,
    tag: "pre",
  };
};

/** The block's nodes, or `null` for a token that shows nothing. */
const blockToken = (token: Token, context: Context): PreparedNode[] | null => {
  switch (token.type) {
    case "paragraph":
      return [{ children: inlineNodes(token.tokens, context), tag: "p" }];
    case "text":
      return inlineNodes(token.tokens ?? [token], context);
    case "heading":
      return [
        {
          children: inlineNodes(token.tokens, context),
          tag: HEADING_TAGS[token.depth - 1] ?? "h6",
        },
      ];
    case "blockquote":
      return [
        {
          children: blockNodes(token.tokens ?? [], context, true),
          tag: "blockquote",
        },
      ];
    case "list":
      return [list(token as Tokens.List, context)];
    case "table":
      return [table(token as Tokens.Table, context)];
    case "code":
      return [codeBlock(token as Tokens.Code, context)];
    case "hr":
      return [{ tag: "hr" }];
    case "space":
    case "def":
    case "html":
    case "footnoteDef":
      return null;
    default:
      return typeof (token as Tokens.Generic).text === "string"
        ? [(token as Tokens.Generic).text]
        : null;
  }
};

const blockNodes = (
  tokens: readonly Token[],
  context: Context,
  around = false
): PreparedNode[] => {
  const nodes: PreparedNode[] = [];
  for (const token of tokens) {
    const block = blockToken(token, context);
    if (block === null) {
      continue;
    }
    if (around || nodes.length > 0) {
      nodes.push(NEWLINE);
    }
    nodes.push(...block);
  }
  if (around && nodes.length > 0) {
    nodes.push(NEWLINE);
  }
  return nodes;
};

const backReferences = (label: string, context: Context): PreparedNode[] => {
  const nodes: PreparedNode[] = [];
  const count = context.referenceCounts.get(label) ?? 1;
  for (let nth = 1; nth <= count; nth++) {
    if (nth > 1) {
      nodes.push(" ");
    }
    nodes.push({ id: footnoteId(label), nth, tag: "noteBack" });
  }
  return nodes;
};

const footnotes = (context: Context): PreparedNode => {
  const notes: PreparedNode[] = [];
  // eslint-disable-next-line @typescript-eslint/prefer-for-of -- the order grows while it is walked
  for (let index = 0; index < context.footnoteOrder.length; index++) {
    const label = context.footnoteOrder[index];
    const tokens = (context.definitions.get(label)?.tokens ?? []).filter(
      (token) => token.type !== "space"
    );
    const tail = tokens.at(-1);
    const body = tokens.map((token): PreparedNode[] =>
      token === tail && token.type === "paragraph"
        ? [
            {
              children: [
                ...inlineNodes(token.tokens, context),
                " ",
                ...backReferences(label, context),
              ],
              tag: "p",
            },
          ]
        : (blockToken(token, context) ?? [])
    );
    if (tail?.type !== "paragraph") {
      body.push([{ children: backReferences(label, context), tag: "p" }]);
    }
    notes.push(NEWLINE, {
      children: [NEWLINE, ...body.flatMap((nodes) => [...nodes, NEWLINE])],
      id: footnoteId(label),
      tag: "note",
    });
  }
  return { children: [...notes, NEWLINE], tag: "notes" };
};

const HIDDEN = new Set(["def", "footnoteDef", "html", "space"]);

const holdsReference = (tokens: Token[] | undefined): boolean =>
  (tokens ?? []).some(
    (token) =>
      token.type === "footnoteRef" ||
      holdsReference((token as Tokens.Generic).tokens)
  );

export const prepareMarkdown = (
  source: string,
  colorCode?: ColorCode
): PreparedMarkdown => {
  const tokens = lexMarkdown(source);
  const definitions = footnoteDefinitions(tokens);
  const nodesOf = (shown: readonly Token[]): PreparedNode[] => {
    const context: Context = {
      colorCode,
      definitions,
      footnoteOrder: [],
      referenceCounts: new Map(),
    };
    const nodes = blockNodes(shown, context);
    if (context.footnoteOrder.length > 0) {
      if (nodes.length > 0) {
        nodes.push(NEWLINE);
      }
      nodes.push(footnotes(context));
    }
    return nodes;
  };
  const opening = tokens.find((token) => !HIDDEN.has(token.type));
  const heading = opening?.type === "heading" ? opening : null;
  return {
    heading: heading && plainText(heading.tokens),
    kind: "markdown",
    nodes: nodesOf(tokens),
    ...(heading && holdsReference(heading.tokens)
      ? { rest: nodesOf(tokens.filter((token) => token !== heading)) }
      : {}),
  };
};
