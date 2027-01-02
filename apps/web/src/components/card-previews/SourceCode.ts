import "./previews.css";
import "./sourceCodePreview.css";
import { type CodeColors, colorRuns } from "@teak/shared/text/preparedText";
import type * as Html from "effect/ui/html/Html";

/** Code as inert text, in the colours the server gave it. */
export const sourceCode = <M>(
  h: Html.H<M>,
  { code, colors }: { code: string; colors: CodeColors }
) =>
  h.pre
    // Long lines scroll, by the arrow keys too.
    .attrs({ "data-not-typeset": "", tabindex: "0" })
    .class("source-code-preview source-code")
    .children(
      h.code.children(
        colorRuns(code, colors).map(({ color, text }) =>
          color === "plain"
            ? text
            : h.span.class(`code-${color}`).children(text)
        )
      )
    );
