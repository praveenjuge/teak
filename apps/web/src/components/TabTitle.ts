import { Schema } from "effect";
import * as Head from "effect/ui/Head";
import * as Html from "effect/ui/html/Html";

/**
 * Names the tab, over the page's own name, for a view that only knows its
 * title from what it reads: a component's `head` sees its props, not reads.
 */
export const TabTitle = Html.component({
  name: "TabTitle",
  props: Schema.Struct({ title: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  head: ({ props }) => [Head.title(props.title)],
  view: (h) => h.span.attr("hidden", ""),
});
