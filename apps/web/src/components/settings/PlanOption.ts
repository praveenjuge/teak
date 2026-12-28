import "./settings.css";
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
    .class("plan-option", selected ? "plan-option-picked" : "plan-option-other")
    .children(
      h.input
        .attrs({ type: "radio", name: "plan", value: plan.planId })
        .class("visually-hidden")
        .checked(selected)
        .disabled(disabled)
        .on("change", select),
      h.span.class("row-apart").children(
        h.span.class("plan-option-name").children(plan.title),
        h.span
          .attr("aria-hidden", "true")
          .class("plan-option-radio", selected && "plan-option-radio-picked")
          .children(selected && h.span.class("plan-option-radio-dot"))
      ),
      h.span
        .class("plan-option-price")
        .children(
          h.span.class("plan-option-amount").children(plan.price),
          h.span.class("note").children(plan.intervalLabel)
        ),
      plan.badge && h.span.class("plan-option-saving").children(plan.badge)
    );
}

export function usageMeter<M>(
  h: Html.H<M>,
  props: { count: number; usage: string; usageLabel: string }
) {
  const used = Math.min(props.count, FREE_TIER_LIMIT);
  const percent = Math.round((used / FREE_TIER_LIMIT) * 100);
  return h.div.class("row-wide").children(
    h.div
      .attrs({
        role: "progressbar",
        "aria-label": props.usageLabel,
        "aria-valuemin": "0",
        "aria-valuemax": String(FREE_TIER_LIMIT),
        "aria-valuenow": String(used),
        "aria-valuetext": props.usage,
      })
      .class("usage-meter")
      .children(
        h.div
          .class(
            "usage-meter-bar",
            percent >= 90 ? "usage-meter-full" : "dot-primary"
          )
          .style({ width: `${percent}%` })
      ),
    h.span.class("usage-meter-text").children(props.usage)
  );
}
