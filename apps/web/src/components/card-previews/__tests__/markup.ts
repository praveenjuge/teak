import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as HtmlServer from "effect/ui/html/HtmlServer";
import type { MarkdownNode } from "../MarkdownRenderer";

/** The HTML of the nodes a view function gives. */
export const markupOf = (
  children: (h: Html.H<never>) => MarkdownNode<never>[]
) => {
  const Page = Html.component({
    name: "Page",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => h.div.children(children(h)),
  });
  return Effect.runSync(HtmlServer.renderToHtml(Page, {}, { budget: 0 })).html;
};
