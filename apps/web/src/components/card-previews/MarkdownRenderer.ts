import {
  decodeEntities,
  type FootnoteDefToken,
  type FootnoteRefToken,
  footnoteDefinitions,
  footnoteKey,
  isSafeHref,
  isSafeSrc,
  lexMarkdown,
  withoutOpeningTitle,
} from "@teak/shared/markdownTokens";
import type * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import type { Token, Tokens } from "marked";

/**
 * Markdown as Effect UI nodes, straight from marked's tokens. Nothing is set
 * as HTML, so raw HTML tokens are dropped (their inner text stays) and a link
 * is only kept over http, https, mailto or a relative address.
 *
 * The tokens come from @teak/shared/markdownTokens. The reader text
 * highlights anchor to (`markdownToReaderText`) walks the same tokens and
 * breaks lines where this does, so the text the reader shows and the text
 * highlights anchor to stay the same.
 */

export type MarkdownNode<M> = View.Children<M, Html.Host>[number];

export interface MarkdownImage {
  alt: string;
  /** Its own among the document's images and code blocks, for a child component. */
  key: string;
  src: string;
  title?: string;
}

export interface MarkdownRenderOptions<M> {
  codeBlock?: (block: {
    code: string;
    key: string;
    language?: string;
  }) => MarkdownNode<M>;
  demoteH1?: boolean;
  image?: (image: MarkdownImage) => MarkdownNode<M>;
  /** Opens links in a new tab. */
  newTab?: boolean;
  openingTitle?: string;
  /** The class of a box around each table, for one that scrolls on its own. */
  tableClass?: string;
}

const NEWLINE = "\n";
const FOOTNOTES_LABEL = "Footnotes";
const BACK_LABEL = "Back to reference ";
const BACK_ARROW = "\u21a9";
const WHITESPACE = /\s+/gu;
const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

interface Context<M> {
  definitions: Map<string, FootnoteDefToken>;
  footnoteOrder: string[];
  h: Html.H<M>;
  options: MarkdownRenderOptions<M>;
  parts: number;
  referenceCounts: Map<string, number>;
}

const footnoteId = (label: string) => encodeURIComponent(label.toLowerCase());

const partKey = <M>(context: Context<M>) => {
  context.parts += 1;
  return String(context.parts);
};

function footnoteReference<M>(token: FootnoteRefToken, context: Context<M>) {
  const { h } = context;
  const label = footnoteKey(token.label);
  if (!context.definitions.has(label)) {
    return `[^${token.label}]`;
  }
  let index = context.footnoteOrder.indexOf(label);
  if (index < 0) {
    index = context.footnoteOrder.push(label) - 1;
  }
  const count = (context.referenceCounts.get(label) ?? 0) + 1;
  context.referenceCounts.set(label, count);
  const id = footnoteId(label);
  return h.sup.children(
    h.a
      .attrs({
        "aria-describedby": "user-content-footnote-label",
        "data-footnote-ref": "",
        href: `#user-content-fn-${id}`,
        id: `user-content-fnref-${id}${count > 1 ? `-${count}` : ""}`,
      })
      .children(String(index + 1))
  );
}

function renderInlineToken<M>(
  token: Token,
  context: Context<M>
): MarkdownNode<M>[] {
  const { h, options } = context;
  switch (token.type) {
    case "text":
      return token.tokens
        ? renderInline(token.tokens, context)
        : [decodeEntities(token.text)];
    case "escape":
      return [token.text];
    case "strong":
      return [h.strong.children(renderInline(token.tokens, context))];
    case "em":
      return [h.em.children(renderInline(token.tokens, context))];
    case "del":
      return [h.del.children(renderInline(token.tokens, context))];
    case "codespan":
      return [h.code.children(token.text)];
    case "br":
      return [h.br, NEWLINE];
    case "link": {
      const children = renderInline(token.tokens, context);
      const { href } = token as Tokens.Link;
      return isSafeHref(href)
        ? [
            h.a
              .attrs({
                href,
                rel: "noopener noreferrer",
                target: options.newTab ? "_blank" : undefined,
              })
              .children(children),
          ]
        : children;
    }
    case "image": {
      const { href, title, text } = token as Tokens.Image;
      const alt = decodeEntities(text);
      if (options.image) {
        return [
          options.image({
            alt,
            key: partKey(context),
            src: href,
            title: title ?? undefined,
          }),
        ];
      }
      return isSafeSrc(href)
        ? [h.img.attrs({ alt, src: href, title: title ?? undefined })]
        : [];
    }
    case "footnoteRef":
      return [footnoteReference(token as FootnoteRefToken, context)];
    case "html":
      return [];
    default:
      return typeof (token as Tokens.Generic).text === "string"
        ? [(token as Tokens.Generic).text]
        : [];
  }
}

const renderInline = <M>(
  tokens: Token[] | undefined,
  context: Context<M>
): MarkdownNode<M>[] =>
  (tokens ?? []).flatMap((token) => renderInlineToken(token, context));

function renderListItem<M>(
  item: Tokens.ListItem,
  context: Context<M>
): MarkdownNode<M> {
  const { h } = context;
  const children = item.tokens.filter((token) => token.type !== "space");
  const nodes: MarkdownNode<M>[] = [];
  children.forEach((child, index) => {
    const isText = child.type === "text" || child.type === "paragraph";
    if (child.type === "checkbox") {
      nodes.push(
        h.input
          .attr("type", "checkbox")
          .checked(Boolean((child as Tokens.Checkbox).checked))
          .disabled(true),
        " "
      );
      return;
    }
    if (item.loose || !isText || index > 0) {
      nodes.push(NEWLINE);
    }
    nodes.push(
      ...(isText && !item.loose
        ? renderInline(child.tokens, context)
        : (renderBlock(child, context) ?? []))
    );
  });
  const tail = children.at(-1);
  if (
    item.loose ||
    (tail && tail.type !== "text" && tail.type !== "paragraph")
  ) {
    nodes.push(NEWLINE);
  }
  return h.li.class(item.task && "task-list-item").children(nodes);
}

function renderList<M>(
  list: Tokens.List,
  context: Context<M>
): MarkdownNode<M> {
  const { h } = context;
  const items = list.items
    .flatMap((item): MarkdownNode<M>[] => [
      NEWLINE,
      renderListItem(item, context),
    ])
    .concat(NEWLINE);
  const className =
    list.items.some((item) => item.task) && "contains-task-list";
  return list.ordered
    ? h.ol
        .class(className)
        .attr("start", list.start === 1 ? undefined : String(list.start))
        .children(items)
    : h.ul.class(className).children(items);
}

function renderTable<M>(
  table: Tokens.Table,
  context: Context<M>
): MarkdownNode<M> {
  const { h, options } = context;
  const cell = ({ align, header, tokens }: Tokens.TableCell) =>
    (header ? h.th : h.td)
      .attr("align", align ?? undefined)
      .children(renderInline(tokens, context));
  const element = h.table.children(
    h.thead.children(h.tr.children(table.header.map(cell))),
    table.rows.length > 0 &&
      h.tbody.children(table.rows.map((row) => h.tr.children(row.map(cell))))
  );
  return options.tableClass
    ? h.div.class(options.tableClass).children(element)
    : element;
}

function renderCodeBlock<M>(
  token: Tokens.Code,
  context: Context<M>
): MarkdownNode<M> {
  const { h, options } = context;
  const language = token.lang?.trim().split(WHITESPACE)[0] || undefined;
  const code = `${token.text}\n`;
  return options.codeBlock
    ? options.codeBlock({ code, key: partKey(context), language })
    : h.pre.children(
        h.code.class(language && `language-${language}`).children(code)
      );
}

/** The block's nodes, or `null` for a token that shows nothing. */
function renderBlock<M>(
  token: Token,
  context: Context<M>
): MarkdownNode<M>[] | null {
  const { h, options } = context;
  switch (token.type) {
    case "paragraph":
      return [h.p.children(renderInline(token.tokens, context))];
    case "text":
      return renderInline(token.tokens ?? [token], context);
    case "heading": {
      const depth = token.depth === 1 && options.demoteH1 ? 2 : token.depth;
      return [
        h[HEADINGS[depth - 1] ?? "h6"].children(
          renderInline(token.tokens, context)
        ),
      ];
    }
    case "blockquote":
      return [
        h.blockquote.children(renderBlocks(token.tokens ?? [], context, true)),
      ];
    case "list":
      return [renderList(token as Tokens.List, context)];
    case "table":
      return [renderTable(token as Tokens.Table, context)];
    case "code":
      return [renderCodeBlock(token as Tokens.Code, context)];
    case "hr":
      return [h.hr];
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
}

function renderBlocks<M>(
  tokens: Token[],
  context: Context<M>,
  around = false
): MarkdownNode<M>[] {
  const nodes: MarkdownNode<M>[] = [];
  for (const token of tokens) {
    const block = renderBlock(token, context);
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
}

function renderBackReferences<M>(
  label: string,
  context: Context<M>
): MarkdownNode<M>[] {
  const { h } = context;
  const id = footnoteId(label);
  const count = context.referenceCounts.get(label) ?? 1;
  const links: MarkdownNode<M>[] = [];
  for (let reference = 1; reference <= count; reference++) {
    const suffix = reference > 1 ? `-${reference}` : "";
    if (reference > 1) {
      links.push(" ");
    }
    links.push(
      h.a
        .attrs({
          "aria-label": [BACK_LABEL, id, suffix].join(""),
          "data-footnote-backref": "",
          href: `#user-content-fnref-${id}${suffix}`,
        })
        .class("data-footnote-backref")
        .children(
          BACK_ARROW,
          reference > 1 && h.sup.children(String(reference))
        )
    );
  }
  return links;
}

function renderFootnotes<M>(context: Context<M>): MarkdownNode<M> {
  const { h } = context;
  const items: MarkdownNode<M>[] = [];
  // biome-ignore lint/style/useForOf: the order grows while it is walked
  for (let index = 0; index < context.footnoteOrder.length; index++) {
    const label = context.footnoteOrder[index];
    const tokens = (context.definitions.get(label)?.tokens ?? []).filter(
      (token) => token.type !== "space"
    );
    const tail = tokens.at(-1);
    const body = tokens.map((token) =>
      token === tail && token.type === "paragraph"
        ? [
            h.p.children(
              renderInline(token.tokens, context),
              " ",
              renderBackReferences(label, context)
            ),
          ]
        : (renderBlock(token, context) ?? [])
    );
    if (tail?.type !== "paragraph") {
      body.push([h.p.children(renderBackReferences(label, context))]);
    }
    items.push(
      NEWLINE,
      h.li.attr("id", `user-content-fn-${footnoteId(label)}`).children(
        NEWLINE,
        body.flatMap((nodes) => [...nodes, NEWLINE])
      )
    );
  }
  return h.section.attr("data-footnotes", "").class("footnotes").children(
    h.h2
      .attr("id", "user-content-footnote-label")
      .class("sr-only")
      // The reader text (@teak/shared/highlights/readerText) has this label.
      .children(FOOTNOTES_LABEL),
    NEWLINE,
    h.ol.children(items, NEWLINE)
  );
}

/** Markdown as nodes: `renderMarkdownTokens` over its tokens. */
export const renderMarkdown = <M>(
  h: Html.H<M>,
  source: string,
  options: MarkdownRenderOptions<M> = {}
): MarkdownNode<M>[] => renderMarkdownTokens(h, lexMarkdown(source), options);

/**
 * Markdown's tokens (`lexMarkdown`, here or in the text preview worker) as
 * Effect UI nodes.
 */
export function renderMarkdownTokens<M>(
  h: Html.H<M>,
  tokens: Token[],
  options: MarkdownRenderOptions<M> = {}
): MarkdownNode<M>[] {
  const context: Context<M> = {
    definitions: footnoteDefinitions(tokens),
    footnoteOrder: [],
    h,
    options,
    parts: 0,
    referenceCounts: new Map(),
  };
  const content = renderBlocks(
    withoutOpeningTitle(tokens, options.openingTitle),
    context
  );
  if (context.footnoteOrder.length === 0) {
    return content;
  }
  if (content.length > 0) {
    content.push(NEWLINE);
  }
  content.push(renderFootnotes(context));
  return content;
}
