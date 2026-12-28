import "./settings.css";
import type * as Html from "effect/ui/html/Html";
import { ArrowUpRight } from "vadivam";
import { buttonVariants } from "../ui/buttonVariants";
import { Icon } from "../ui/Icon";
import { spinner } from "../ui/parts";

export function customerPortalButton<M>(
  h: Html.H<M>,
  label: string,
  loading: boolean,
  loadingLabel: string,
  open: M
) {
  return h.button
    .attrs({ "aria-label": label, type: "button", "data-slot": "button" })
    .class(buttonVariants({ variant: "link", size: "sm" }), "customer-portal")
    .disabled(loading)
    .on("click", open)
    .children(
      loading ? spinner(h, loadingLabel) : label,
      !loading && Icon(h, ArrowUpRight, { class: "icon-sm" })
    );
}
