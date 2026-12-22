import type * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import { LoaderCircle } from "vadivam";
import { cn } from "@/lib/utils";
import { Icon } from "../ui/Icon";

export function spinner<M>(h: Html.H<M>, label: string) {
  return h.span
    .attrs({ role: "status", "aria-label": label })
    .children(Icon(h, LoaderCircle, { class: "size-4 animate-spin" }));
}

/** One line of a Settings card; `labelId` makes its label the card's heading. */
export function dataRow<M>(
  h: Html.H<M>,
  {
    icon,
    label,
    labelId,
    description,
    action,
  }: {
    icon?: View.Input<M>;
    label: View.Input<M>;
    labelId?: string;
    description?: View.Input<M>;
    action: View.Input<M>;
  }
) {
  const labelClass = "text-sm leading-5 font-normal";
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
              labelId
                ? h.h3.attr("id", labelId).class(labelClass).children(label)
                : h.div.class(labelClass).children(label),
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

/** A row's or section's icon on its colored tile. */
export function iconTile<M>(
  h: Html.H<M>,
  icon: Parameters<typeof Icon>[1],
  color: string
) {
  return h.span
    .attr("aria-hidden", "true")
    .class(
      cn("flex size-7 shrink-0 items-center justify-center rounded-lg", color)
    )
    .children(Icon(h, icon, { class: "size-4" }));
}

/** A card named by the row or caption whose id is `${id}-title`. */
export function settingsCard<M, R = never>(
  h: Html.H<M>,
  id: string,
  ...children: View.Input<M, R>[]
) {
  return h.section
    .attrs({
      id,
      "aria-labelledby": `${id}-title`,
      "data-slot": "settings-section",
    })
    .class("scroll-mt-20")
    .children(
      h.div
        .attr("data-slot", "settings-group")
        .class("bg-card divide-y overflow-hidden rounded-xl border")
        .children(...children)
    );
}

/** A card under a caption, with an optional link or button beside it. */
export function settingsList<M, R = never>(
  h: Html.H<M>,
  { id, title, action }: { id: string; title: string; action?: View.Input<M> },
  ...children: View.Input<M, R>[]
) {
  return h.section
    .attrs({
      id,
      "aria-labelledby": `${id}-title`,
      "data-slot": "settings-section",
    })
    .class("scroll-mt-20 space-y-2")
    .children(
      h.div
        .class(
          "flex min-h-7 flex-wrap items-center justify-between gap-x-3 px-1"
        )
        .children(
          h.h3
            .attr("id", `${id}-title`)
            .class("text-muted-foreground text-[13px] leading-5 font-medium")
            .children(title),
          action
        ),
      h.div
        .attr("data-slot", "settings-group")
        .class("bg-card divide-y overflow-hidden rounded-xl border")
        .children(...children)
    );
}

export function listSkeleton<M>(h: Html.H<M>, label: string, rows = 2) {
  const bar = (width: string) =>
    h.span.class("bg-muted block h-3 animate-pulse rounded-full", width);
  const row = () =>
    h.div
      .class("flex items-center gap-3 px-4 py-3")
      .children(
        h.span.class("bg-muted size-7 shrink-0 animate-pulse rounded-lg"),
        h.span.class("flex-1 space-y-2").children(bar("w-2/5"), bar("w-1/4"))
      );
  return h.div.attrs({ "aria-busy": "true", role: "status" }).children(
    h.span.class("sr-only").children(label),
    h.div
      .attr("aria-hidden", "true")
      .class("divide-y")
      .children(Array.from({ length: rows }, row))
  );
}

/** The item that takes a removed one's place, or the last; none if empty. */
export const neighborOf = <Item extends { readonly id: string }>(
  items: readonly Item[],
  id: string
): Item | undefined => {
  const at = items.findIndex((item) => item.id === id);
  const left = items.filter((item) => item.id !== id);
  return left[Math.min(Math.max(at, 0), left.length - 1)];
};

export function settingsPage<M, R = never>(
  h: Html.H<M>,
  title: string,
  ...sections: View.Input<M, R>[]
) {
  return h.div
    .class("contents")
    .children(
      h.h2
        .class("pb-6 text-[22px] leading-7 font-semibold tracking-tight")
        .children(title),
      h.div.class("flex flex-col gap-7").children(...sections)
    );
}
