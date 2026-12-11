import { common, createLowlight } from "lowlight";

/**
 * Code highlighting with lowlight (highlight.js grammars), shared by the
 * page and the text preview worker, which highlights long code off the main
 * thread.
 */

const highlighter = createLowlight(common);

const GRAMMARS: Record<string, string> = {
  css: "css",
  html: "xml",
  javascript: "javascript",
  js: "javascript",
  jsx: "javascript",
  json: "json",
  markdown: "markdown",
  markup: "xml",
  mdx: "xml",
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
};

/** The grammar a language highlights with, if Teak highlights it. */
export const grammarFor = (language?: string): string | undefined =>
  language && Object.hasOwn(GRAMMARS, language)
    ? GRAMMARS[language]
    : undefined;

/** A highlighted node: text, or an element with its classes and children. */
export type HighlightNode = ReturnType<
  typeof highlighter.highlight
>["children"][number];

/** `code`'s highlighted tree under `grammar`. */
export const highlightCode = (grammar: string, code: string): HighlightNode[] =>
  highlighter.highlight(grammar, code).children;
