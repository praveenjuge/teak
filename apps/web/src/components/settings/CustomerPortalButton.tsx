import type * as Html from "effect/ui/html/Html";
import { ArrowUpRight, LoaderCircle } from "vadivam";
import { buttonVariants } from "../ui/buttonVariants";
import { Icon } from "../ui/Icon";

export function billingSpinner<M>(h: Html.H<M>, loadingLabel: string) {
  return h.span
    .attrs({ role: "status", "aria-label": loadingLabel })
    .children(Icon(h, LoaderCircle, { class: "size-4 animate-spin" }));
}

export function customerPortalButton<M>(
  h: Html.H<M>,
  label: string,
  loading: boolean,
  loadingLabel: string,
  open: M
) {
  return h.button
    .attrs({ "aria-label": label, type: "button", "data-slot": "button" })
    .class(
      buttonVariants({ variant: "link", size: "sm" }),
      "text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
    )
    .disabled(loading)
    .on("click", open)
    .children(
      loading ? billingSpinner(h, loadingLabel) : label,
      !loading && Icon(h, ArrowUpRight, { class: "size-3.5" })
    );
}
