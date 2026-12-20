import type * as Html from "effect/ui/html/Html";
import type { IconNode } from "vadivam";

export const Icon = <M>(
  h: Html.H<M>,
  icon: IconNode,
  options: { readonly class?: string; readonly strokeWidth?: number } = {}
) =>
  h.svg
    .attrs({
      "aria-hidden": "true",
      fill: "none",
      height: "24",
      stroke: "currentColor",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-width": String(options.strokeWidth ?? 2),
      viewBox: "0 0 24 24",
      width: "24",
    })
    .class("vadivam", options.class)
    .children(icon.map(([, attrs]) => h.path.attr("d", String(attrs.d ?? ""))));
