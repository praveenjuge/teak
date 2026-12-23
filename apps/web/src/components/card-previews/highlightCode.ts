import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import { createLowlight } from "lowlight";

/**
 * Code highlighting with lowlight, holding only the highlight.js grammars
 * `codeGrammars.ts` names. The page never loads this file itself: code is highlighted in the text preview worker
 * (`lib/textPreviewWorker.ts`), and only where there is no worker (tests)
 * or the worker fails is this loaded on its own (`previewText.ts`).
 */

const highlighter = createLowlight({
  css,
  javascript,
  json,
  markdown,
  typescript,
  xml,
});

export type HighlightNode = ReturnType<
  typeof highlighter.highlight
>["children"][number];

export const highlightCode = (grammar: string, code: string): HighlightNode[] =>
  highlighter.highlight(grammar, code).children;
