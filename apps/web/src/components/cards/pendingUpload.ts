import type { TeakTranslator } from "@teak/shared/i18n";
import type * as Html from "effect/ui/html/Html";
import { CircleExclamationPoint, LoaderCircle } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import type { PendingUpload } from "@/lib/upload/pendingUploads";

type Words = TeakTranslator<"cards.pendingUpload">;

/**
 * Over a file card whose upload failed: why, with Retry and Remove. It sits
 * beside the card, not in it, since the card itself can't be pressed yet.
 */
export const uploadFailure = <M>(
  h: Html.H<M>,
  t: Words,
  reason: string,
  on: { readonly retry: M; readonly remove: M }
) => {
  const button = (label: string, variant: "ghost" | "outline", message: M) =>
    h.button
      .attrs({ "data-slot": "button", type: "button" })
      .class(buttonVariants({ size: "sm", variant }))
      .on("click", () => message)
      .children(label);
  return h.div
    .class(
      "bg-background/85 absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-2xl p-3 text-center"
    )
    .children(
      h.p
        .attrs({ role: "alert", title: reason })
        .class("text-destructive flex items-center gap-1.5 text-sm font-medium")
        .children(
          Icon(h, CircleExclamationPoint, { class: "size-4" }),
          t("failed")
        ),
      h.div
        .class("flex gap-2")
        .children(
          button(t("retry"), "outline", on.retry),
          button(t("remove"), "ghost", on.remove)
        )
    );
};

/** Over a card that isn't saved yet: a spinner, and its upload's progress. */
export const pendingMark = <M>(
  h: Html.H<M>,
  t: Words,
  upload: PendingUpload | null
) => [
  h.div
    .class("absolute inset-0 z-10 flex items-center justify-center")
    .children(
      Icon(h, LoaderCircle, {
        class: "text-muted-foreground size-4 animate-spin",
      })
    ),
  upload &&
    h.div
      .attrs({
        "aria-label": t("uploading", { percent: upload.progress }),
        "aria-valuemax": "100",
        "aria-valuemin": "0",
        "aria-valuenow": String(upload.progress),
        role: "progressbar",
      })
      .class(
        "bg-foreground/10 absolute inset-x-4 bottom-2 z-10 h-1 overflow-hidden rounded-full"
      )
      .children(
        h.div
          .class(
            "bg-foreground/60 h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
          )
          .style({ width: `${upload.progress}%` })
      ),
];
