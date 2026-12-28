import "./previews.css";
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
      ? "lightbox-fit-width"
      : "lightbox-fit-screen",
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
        .class("no-box")
        .children(
          d
            .portal(h.div)
            ?.children(
              d
                .backdrop(h.div.class(dialogBackdrop, "lightbox-backdrop"))
                ?.children(),
              d
                .popup(
                  h.div
                    .attrs({ [LIGHTBOX_ATTRIBUTE]: "", "aria-label": name })
                    .class("lightbox")
                )
                .children(
                  ...children,
                  d
                    .close(
                      h.button
                        .attrs({ "aria-label": labels.close, type: "button" })
                        .class("lightbox-close")
                    )
                    .children(Icon(h, X, { class: "icon-lg" }))
                )
            )
        ),
  });
