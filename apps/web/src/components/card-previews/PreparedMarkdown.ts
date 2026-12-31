import { BACK_ARROW, FOOTNOTES_LABEL } from "@teak/shared/highlights/constants";
import type {
  PreparedElement,
  PreparedNode,
} from "@teak/shared/text/preparedText";
import type * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";

/**
 * Markdown the server parsed (`@teak/shared/text/preparedMarkdown`) as Effect UI
 * nodes. Nothing is set as HTML. Highlights anchor to the text shown, so
 * every string is drawn, in order, and nothing is added.
 */

export type MarkdownNode<M> = View.Children<M, Html.Host>[number];

export interface MarkdownImage {
  alt: string;
  /** Its own among the document's images, for a child component. */
  key: string;
  src: string;
  title: string | null;
}

export interface MarkdownRenderOptions<M> {
  codeBlock?: (
    block: Extract<PreparedElement, { tag: "pre" }>
  ) => MarkdownNode<M>;
  demoteH1?: boolean;
  image?: (image: MarkdownImage) => MarkdownNode<M>;
  /** Opens links in a new tab. */
  newTab?: boolean;
  /** The class of a box around each table, for one that scrolls on its own. */
  tableClass?: string;
}

const BACK_LABEL = "Back to reference ";

const nthSuffix = (nth: number) => (nth > 1 ? `-${nth}` : "");

/** The server's Markdown as Effect UI nodes. */
export const drawMarkdown = <M>(
  h: Html.H<M>,
  nodes: readonly PreparedNode[],
  options: MarkdownRenderOptions<M> = {}
): MarkdownNode<M>[] => {
  let images = 0;

  const draw = (children: readonly PreparedNode[]): MarkdownNode<M>[] =>
    children.map((node) => (typeof node === "string" ? node : element(node)));

  const element = (node: PreparedElement): MarkdownNode<M> => {
    switch (node.tag) {
      case "a":
        return h.a
          .attrs({
            href: node.href,
            rel: "noopener noreferrer",
            target: options.newTab ? "_blank" : undefined,
          })
          .children(draw(node.children));
      case "br":
        return h.br;
      case "check":
        return h.input
          .attr("type", "checkbox")
          .checked(node.checked)
          .disabled(true);
      case "hr":
        return h.hr;
      case "img": {
        const { alt, src, title } = node;
        images += 1;
        return options.image
          ? options.image({ alt, key: String(images), src, title })
          : h.img.attrs({ alt, src, title: title ?? undefined });
      }
      case "h1":
        return (options.demoteH1 ? h.h2 : h.h1).children(draw(node.children));
      case "li":
        return h.li
          .class(node.task && "task-list-item")
          .children(draw(node.children));
      case "note":
        return h.li
          .attr("id", `user-content-fn-${node.id}`)
          .children(draw(node.children));
      case "noteBack": {
        const suffix = nthSuffix(node.nth);
        return h.a
          .attrs({
            "aria-label": [BACK_LABEL, node.id, suffix].join(""),
            "data-footnote-backref": "",
            href: `#user-content-fnref-${node.id}${suffix}`,
          })
          .class("data-footnote-backref")
          .children(
            BACK_ARROW,
            node.nth > 1 && h.sup.children(String(node.nth))
          );
      }
      case "noteRef":
        return h.sup.children(
          h.a
            .attrs({
              "aria-describedby": "user-content-footnote-label",
              "data-footnote-ref": "",
              href: `#user-content-fn-${node.id}`,
              id: `user-content-fnref-${node.id}${nthSuffix(node.nth)}`,
            })
            .children(String(node.number))
        );
      case "notes":
        return h.section
          .attr("data-footnotes", "")
          .class("footnotes")
          .children(
            h.h2
              .attr("id", "user-content-footnote-label")
              .class("visually-hidden")
              .children(FOOTNOTES_LABEL),
            "\n",
            h.ol.children(draw(node.children))
          );
      case "ol":
        return h.ol
          .class(holdsTask(node.children) && "contains-task-list")
          .attr("start", node.start === 1 ? undefined : String(node.start))
          .children(draw(node.children));
      case "pre":
        return options.codeBlock
          ? options.codeBlock(node)
          : h.pre
              .attr("tabindex", "0")
              .children(
                h.code
                  .class(node.language && `language-${node.language}`)
                  .children(node.code)
              );
      case "table": {
        const table = h.table.children(draw(node.children));
        return options.tableClass
          ? h.div
              .attr("tabindex", "0")
              .class(options.tableClass)
              .children(table)
          : table;
      }
      case "td":
      case "th":
        return h[node.tag]
          .attr("align", node.align ?? undefined)
          .children(draw(node.children));
      case "ul":
        return h.ul
          .class(holdsTask(node.children) && "contains-task-list")
          .children(draw(node.children));
      default:
        return h[node.tag].children(draw(node.children));
    }
  };

  return draw(nodes);
};

const holdsTask = (items: readonly PreparedNode[]) =>
  items.some(
    (item) => typeof item !== "string" && item.tag === "li" && item.task
  );
