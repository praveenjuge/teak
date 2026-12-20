import type * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import { LoaderCircle } from "vadivam";
import { Icon } from "../ui/Icon";

export function spinner<M>(h: Html.H<M>, label: string) {
  return h.span
    .attrs({ role: "status", "aria-label": label })
    .children(Icon(h, LoaderCircle, { class: "size-4 animate-spin" }));
}
export function dataRow<M>(
  h: Html.H<M>,
  {
    icon,
    label,
    description,
    action,
  }: {
    icon?: View.Input<M>;
    label: View.Input<M>;
    description?: View.Input<M>;
    action: View.Input<M>;
  }
) {
  return h.div
    .attr("data-slot", "settings-row")
    .class(
      "fallback:min-h-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
    )
    .children(
      h.div
        .class("flex min-w-0 flex-1 basis-24 items-center gap-3")
        .children(
          icon,
          h.div
            .class("min-w-0 flex-1")
            .children(
              h.div.class("text-sm leading-5 font-normal").children(label),
              description &&
                h.div
                  .class("text-muted-foreground text-[13px] leading-5")
                  .children(description)
            )
        ),
      h.div
        .class("flex max-w-full shrink-0 flex-wrap items-center gap-2")
        .children(action)
    );
}
