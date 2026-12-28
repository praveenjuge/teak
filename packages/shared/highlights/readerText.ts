import { parseArticleImageToken } from "../text/article";
import { prepareMarkdown } from "../text/preparedMarkdown";
import { type PreparedNode, withoutTitle } from "../text/preparedText";
import { normalizeReaderText } from "./anchor";
import { BACK_ARROW, FOOTNOTES_LABEL } from "./constants";

const textOf = (nodes: readonly PreparedNode[], imageCount: number): string =>
  nodes
    .map((node) => {
      if (typeof node === "string") {
        return node;
      }
      switch (node.tag) {
        case "br":
        case "check":
        case "hr":
          return "";
        case "img": {
          // The reader shows an image's caption, and only its own images.
          const index = parseArticleImageToken(node.src);
          return index !== null && index < imageCount ? (node.title ?? "") : "";
        }
        case "noteBack":
          return node.nth > 1 ? `${BACK_ARROW}${node.nth}` : BACK_ARROW;
        case "noteRef":
          return String(node.number);
        case "notes":
          return `${FOOTNOTES_LABEL}\n${textOf(node.children, imageCount)}`;
        case "pre":
          return node.code;
        default:
          return textOf(node.children, imageCount);
      }
    })
    .join("");

/** An article's text as the reader shows it, which highlights anchor to. */
export const markdownToReaderText = (
  markdown: string,
  { imageCount = 0, title }: { imageCount?: number; title?: string } = {}
): string =>
  normalizeReaderText(
    textOf(withoutTitle(prepareMarkdown(markdown), title), imageCount)
  );
