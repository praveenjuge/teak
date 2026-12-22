import { common, createLowlight } from "lowlight";

/**
 * Code highlighting with lowlight (highlight.js grammars). The page never
 * loads this file itself: code is highlighted in the text preview worker
 * (`lib/textPreviewWorker.ts`), and only where there is no worker (tests)
 * or the worker fails is this loaded on its own (`previewText.ts`).
 */

const highlighter = createLowlight(common);

export type HighlightNode = ReturnType<
  typeof highlighter.highlight
>["children"][number];

export const highlightCode = (grammar: string, code: string): HighlightNode[] =>
  highlighter.highlight(grammar, code).children;
