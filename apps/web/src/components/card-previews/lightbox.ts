import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import type * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import type * as View from "effect/ui/View";
import { X } from "vadivam";
import { dialogBackdrop } from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
import type { Translations } from "@/lib/i18n";
import { LIGHTBOX_ATTRIBUTE } from "@/lib/keyboardShortcuts";

export const LightboxLabels = Schema.Struct({
  close: Schema.String,
  open: Schema.String,
});

export const lightboxLabels = ({ t }: Translations) => ({
  close: t("common")("close"),
  open: t("cardPreviews")("fullScreen"),
});

/** The size of a picture or video, in its own pixels. */
export const MediaSize = Schema.Struct({
  height: Schema.Number,
  width: Schema.Number,
});

export const Measured = Schema.TaggedStruct("Measured", { size: MediaSize });

/** Asks the element on the page how big its picture is. */
export const MeasureImage = Command.make(
  "MeasureImage",
  { args: { fallback: MediaSize, id: Schema.String } },
  ({ fallback, id }) =>
    Effect.sync(() => {
      const image = document.getElementById(id);
      const known =
        image instanceof HTMLImageElement &&
        image.naturalWidth > 0 &&
        image.naturalHeight > 0;
      return Measured.make({
        size: known
          ? { height: image.naturalHeight, width: image.naturalWidth }
          : fallback,
      });
    })
);

/** From this ratio a picture, such as a whole page, scrolls instead of fitting. */
const SCROLLING_RATIO = 2.5;

/** As large as the window allows, up to `largest` pixels wide. */
export const lightboxFit = (
  { height, width }: typeof MediaSize.Type,
  largest?: number
) => ({
  class:
    height / width >= SCROLLING_RATIO
      ? "h-auto w-[min(var(--lightbox-width),96vw,48rem)]"
      : "h-auto w-[min(var(--lightbox-width),96vw,94dvh*var(--lightbox-ratio))]",
  style: {
    // Keeps its room while it loads.
    "aspect-ratio": `auto ${width} / ${height}`,
    "--lightbox-ratio": String(width / height),
    "--lightbox-width": largest === undefined ? "100vw" : `${largest}px`,
  },
});

/** A picture or a video over the whole window, until it is dismissed. */
export const lightbox = <M, R = never>(
  h: Html.H<M>,
  {
    close,
    labels,
    name,
    open,
  }: {
    close: M;
    labels: typeof LightboxLabels.Type;
    /** What it shows, for screen readers. */
    name: string;
    open: boolean;
  },
  children: View.Children<M, R>
) =>
  Dialog(h, {
    key: "lightbox",
    props: { forceRenderBackdrop: true, modal: true, open },
    onEmit: {
      RequestedClose: () => close,
      RequestedOpen: () => undefined,
      Settled: () => undefined,
    },
    view: (d) =>
      h.div
        .class("contents")
        .children(
          d
            .portal(h.div)
            ?.children(
              d
                .backdrop(h.div.class(dialogBackdrop, "bg-black/90"))
                ?.children(),
              d
                .popup(
                  h.div
                    .attrs({ [LIGHTBOX_ATTRIBUTE]: "", "aria-label": name })
                    .class(
                      "fixed inset-0 m-auto h-fit max-h-dvh w-fit max-w-full overflow-y-auto outline-none transition-opacity duration-200 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none"
                    )
                )
                .children(
                  ...children,
                  d
                    .close(
                      h.button
                        .attrs({ "aria-label": labels.close, type: "button" })
                        .class(
                          "fixed top-[max(0.75rem,env(safe-area-inset-top))] right-3 grid size-10 place-items-center rounded-full bg-black/60 text-white transition-colors outline-none hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-white"
                        )
                    )
                    .children(Icon(h, X, { class: "size-5" }))
                )
            )
        ),
  });
