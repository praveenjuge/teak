import type * as Html from "effect/ui/html/Html";
import { LOGO_PATHS, MARK_RED } from "../logoShapes";
import { WORDMARK_PATHS } from "../wordmarkShapes";

const shapes = <M>(
  h: Html.H<M>,
  paths: readonly { readonly d: string; readonly evenOdd: boolean }[]
) =>
  paths.map(({ d, evenOdd }) =>
    evenOdd
      ? h.path.attrs({ "clip-rule": "evenodd", d, "fill-rule": "evenodd" })
      : h.path.attr("d", d)
  );

/** The red logo mark, for Effect UI. */
export const LogoMark = <M>(h: Html.H<M>, className?: string) =>
  h.svg
    .attrs({
      "aria-hidden": "true",
      fill: MARK_RED,
      height: "24",
      viewBox: "0 0 500 500",
      width: "24",
    })
    .class(className)
    .children(shapes(h, LOGO_PATHS));

/** The wordmark in the text's color, for Effect UI. */
export const Wordmark = <M>(h: Html.H<M>, className?: string) =>
  h.svg
    .attrs({
      "aria-hidden": "true",
      fill: "currentColor",
      height: "20",
      viewBox: "0 0 290 92",
      width: "64",
    })
    .class(className)
    .children(shapes(h, WORDMARK_PATHS));
