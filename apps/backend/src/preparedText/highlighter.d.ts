import type { CodeGrammar } from "@teak/shared/text/preparedText";

export type HighlightNode =
  | {
      children: HighlightNode[];
      properties: { className?: string[] };
      type: "element";
    }
  | { type: "text"; value: string };

/** Code as highlight.js's tree. */
export const highlight: (grammar: CodeGrammar, code: string) => HighlightNode[];
