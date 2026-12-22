import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import type * as Html from "effect/ui/html/Html";

export function planOption<M>(
  h: Html.H<M>,
  plan: {
    planId: string;
    title: string;
    price: string;
    intervalLabel: string;
    badge?: string;
  },
  selected: boolean,
  disabled: boolean,
  select: M
) {
  return h.label
    .class(
      "bg-card has-[:focus-visible]:ring-ring/50 relative flex cursor-pointer flex-col gap-3 rounded-xl border p-4 text-left transition-[border-color,box-shadow] has-[:disabled]:cursor-default has-[:disabled]:opacity-60 has-[:focus-visible]:ring-[3px]",
      selected
        ? "border-primary ring-primary hover:border-primary ring-1"
        : "hover:border-foreground/30"
    )
    .children(
      h.input
        .attrs({ type: "radio", name: "plan", value: plan.planId })
        .class("sr-only")
        .checked(selected)
        .disabled(disabled)
        .on("change", select),
      h.span.class("flex items-center justify-between gap-2").children(
        h.span.class("text-sm font-medium").children(plan.title),
        h.span
          .attr("aria-hidden", "true")
          .class(
            "flex size-4 shrink-0 items-center justify-center rounded-full border",
            selected && "border-primary bg-primary"
          )
          .children(
            selected &&
              h.span.class("bg-primary-foreground size-1.5 rounded-full")
          )
      ),
      h.span
        .class("flex items-baseline gap-1")
        .children(
          h.span
            .class(
              "text-foreground text-2xl font-semibold tracking-tight sm:text-3xl"
            )
            .children(plan.price),
          h.span
            .class("text-muted-foreground text-sm")
            .children(plan.intervalLabel)
        ),
      plan.badge &&
        h.span
          .class(
            "bg-primary text-primary-foreground w-fit rounded-md px-2 py-0.5 text-[11px] leading-4 font-medium sm:rounded-full sm:text-xs"
          )
          .children(plan.badge)
    );
}

export function usageMeter<M>(
  h: Html.H<M>,
  props: { count: number; usage: string; usageLabel: string }
) {
  const used = Math.min(props.count, FREE_TIER_LIMIT);
  const percent = Math.round((used / FREE_TIER_LIMIT) * 100);
  return h.div.class("flex items-center gap-3").children(
    h.div
      .attrs({
        role: "progressbar",
        "aria-label": props.usageLabel,
        "aria-valuemin": "0",
        "aria-valuemax": String(FREE_TIER_LIMIT),
        "aria-valuenow": String(used),
        "aria-valuetext": props.usage,
      })
      .class("bg-muted h-1.5 w-20 overflow-hidden rounded-full sm:w-28")
      .children(
        h.div
          .class(
            "h-full rounded-full transition-[width] duration-500",
            percent >= 90 ? "bg-destructive" : "bg-primary"
          )
          .style({ width: `${percent}%` })
      ),
    h.span
      .class("text-muted-foreground text-sm whitespace-nowrap tabular-nums")
      .children(props.usage)
  );
}
