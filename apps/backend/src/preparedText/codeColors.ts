import {
  CODE_COLORS,
  type CodeColor,
  type CodeColors,
  type CodeGrammar,
} from "@teak/shared/text/preparedText";
import { type HighlightNode, highlight } from "./highlighter.js";

const CLASS_COLORS: Record<string, CodeColor> = {
  "hljs-addition": "number",
  "hljs-built_in": "keyword",
  "hljs-comment": "comment",
  "hljs-deletion": "string",
  "hljs-keyword": "keyword",
  "hljs-literal": "keyword",
  "hljs-name": "keyword",
  "hljs-number": "number",
  "hljs-quote": "comment",
  "hljs-regexp": "string",
  "hljs-selector-class": "selector",
  "hljs-selector-tag": "selector",
  "hljs-string": "string",
  "hljs-title": "title",
  "hljs-type": "type",
};

const colorOf = (classes: readonly string[] = []): CodeColor | undefined =>
  classes.includes("hljs-title") && classes.includes("class_")
    ? "type"
    : CLASS_COLORS[classes[0] ?? ""];

/**
 * Code's colours as runs over its text: each piece takes the colour of the
 * nearest part of the grammar's tree that has one.
 */
export const colorCode = (grammar: CodeGrammar, code: string): CodeColors => {
  const runs: number[] = [];
  const walk = (nodes: readonly HighlightNode[], color: number) => {
    for (const node of nodes) {
      if (node.type === "text") {
        if (node.value.length === 0) {
          continue;
        }
        if (runs.length > 0 && runs.at(-1) === color) {
          runs[runs.length - 2] = (runs.at(-2) ?? 0) + node.value.length;
        } else {
          runs.push(node.value.length, color);
        }
      } else {
        const own = colorOf(node.properties.className);
        walk(node.children, own ? CODE_COLORS.indexOf(own) : color);
      }
    }
  };
  walk(highlight(grammar, code), 0);
  return runs;
};
