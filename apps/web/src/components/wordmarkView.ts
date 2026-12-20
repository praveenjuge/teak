import type * as Html from "effect/ui/html/Html";
import { WORDMARK_PATHS } from "./wordmarkShapes";

export const wordmark = <M>(
  h: Html.H<M>,
  className: string,
  fill = "currentColor"
) =>
  h.svg
    .class(className)
    .attrs({
      "aria-hidden": "true",
      viewBox: "0 0 290 92",
      width: "64",
      height: "20",
      fill,
    })
    .children(
      ...WORDMARK_PATHS.map(({ d, evenOdd }) =>
        evenOdd
          ? h.path.attrs({
              d,
              "clip-rule": "evenodd",
              "fill-rule": "evenodd",
            })
          : h.path.attr("d", d)
      )
    );
