import "./sourceCodePreview.css";
import { type CodeColors, colorRuns } from "@teak/shared/text/preparedText";
import type * as Html from "effect/ui/html/Html";

/** Code as inert text, in the colours the server gave it. */
export const sourceCode = <M>(
  h: Html.H<M>,
  { code, colors }: { code: string; colors: CodeColors }
) =>
  h.pre
    .attr("data-not-typeset", "")
    .class(
      "source-code-preview max-h-[70vh] overflow-auto rounded-xl p-4 font-mono text-xs leading-5"
    )
    .children(
      h.code.children(
        colorRuns(code, colors).map(({ color, text }) =>
          color === "plain"
            ? text
            : h.span.class(`code-${color}`).children(text)
        )
      )
    );
