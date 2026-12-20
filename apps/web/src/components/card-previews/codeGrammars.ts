/**
 * The highlight.js grammar for each language Teak highlights. Kept apart
 * from `highlightCode.ts` so naming a grammar never loads the grammars.
 */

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

export const grammarFor = (language?: string): string | undefined =>
  language && Object.hasOwn(GRAMMARS, language)
    ? GRAMMARS[language]
    : undefined;
