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
  return h.div.class("upload-failure").children(
    h.p
      .attrs({ role: "alert", title: reason })
      .class("upload-failure-text")
      .children(
        Icon(h, CircleExclamationPoint, { class: "icon-md" }),
        t("failed")
      ),
    h.div
      .class("row-gap")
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
  h.div.class("upload-pending").children(
    Icon(h, LoaderCircle, {
      class: "upload-pending-spinner",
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
      .class("upload-progress")
      .children(
        h.div
          .class("upload-progress-bar")
          .style({ width: `${upload.progress}%` })
      ),
];
