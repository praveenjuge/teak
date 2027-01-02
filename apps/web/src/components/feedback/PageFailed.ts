import { Cause, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { reloadingForStaleChunk } from "@/lib/staleChunkReload";
import { SidebarToggleButton } from "../sidebar/SidebarToggle";
import { LoadFailed } from "./LoadFailed";

const AnyCause = Schema.declare(
  (value: unknown): value is Cause.Cause<unknown> => Cause.isCause(value)
);

/** Stands in for a page that broke, beside a sidebar that still works. */
export const PageFailed = Html.component({
  name: "PageFailed",
  props: Schema.Struct({
    boundary: Schema.String,
    cause: AnyCause,
    /** For a page whose own bar, with the phone's menu button, is gone. */
    menuButton: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { boundary, cause, menuButton } = h.props;
    if (reloadingForStaleChunk()) {
      return h.div;
    }
    return h.div.class(menuButton ? "page-body" : "no-box").children(
      menuButton &&
        h.div
          .class("page-failed-header")
          .children(
            SidebarToggleButton(h, { props: { class: "flush-start" } })
          ),
      LoadFailed(h, {
        key: "failed",
        props: { boundary, error: Cause.squash(cause) },
      })
    );
  },
});
