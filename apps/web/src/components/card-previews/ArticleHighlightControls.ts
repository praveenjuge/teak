import "./previews.css";
import { MAX_HIGHLIGHT_NOTE_CHARS } from "@teak/shared/highlights/constants";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import { Popover } from "effect/ui/kit/Popover";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import { Highlighter, Trash, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { dialogBackdrop } from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
import { kbd } from "@/components/ui/parts";
import {
  tooltipArrow,
  tooltipPopup,
  tooltipPositioner,
} from "@/components/ui/tooltipStyles";

const Select = UiSchema.TaggedEnum({
  Commit: {},
  Tip: { open: Schema.Boolean },
});
/** The button over a selected passage, or along the bottom of a small screen. */
export const HighlightButton = Html.component({
  name: "HighlightSelection",
  props: Schema.Struct({
    disabled: Schema.Boolean,
    sheet: Schema.Boolean,
    left: Schema.Number,
    top: Schema.Number,
    label: Schema.String,
    limit: Schema.String,
  }),
  message: Select,
  events: Select,
  model: Schema.Boolean,
}).make({
  init: () => false,
  update: {
    Tip: (_, { open }) => open,
    Commit: ($, event) => ($.props.disabled ? $.model : $.emit(event)),
  },
  view: (h, showTip) => {
    const p = h.props;
    const button = h.button
      .attrs({
        "data-slot": "button",
        type: "button",
        "aria-keyshortcuts": p.sheet ? undefined : "H",
      })
      .class(
        buttonVariants({ variant: "secondary", size: "sm" }),
        !p.sheet && "highlight-button"
      )
      .disabled(p.disabled)
      // Preserve the range until the click can use it.
      .on("mousedown", () => undefined, { preventDefault: "always" })
      .on("click", Select.Commit());
    const content = [
      Icon(h, Highlighter),
      p.label,
      !p.sheet && kbd(h, "H", "highlight-button-key"),
    ];
    if (p.sheet) {
      return h.div.class("highlight-bar").children(button.children(content));
    }
    const position = h.div
      .class("highlight-anchor")
      .attr("style", `left:${p.left}px;top:${p.top}px`);
    if (!p.disabled) {
      return position.children(button.children(content));
    }
    return position.children(
      Tooltip(h, {
        props: {
          open: showTip,
          delay: 150,
          side: "top",
          describesTrigger: true,
        },
        onEmit: {
          RequestedOpen: () => Select.Tip({ open: true }),
          RequestedClose: () => Select.Tip({ open: false }),
        },
        view: (tip) =>
          h.div
            .class("no-box")
            .children(
              tip.trigger(button).children(content),
              tip
                .positioner(h.div.class(tooltipPositioner))
                .children(
                  tip
                    .popup(
                      h.div
                        .attr("data-slot", "tooltip-content")
                        .class(tooltipPopup)
                    )
                    .children(p.limit, tip.arrow(h.div.class(tooltipArrow)))
                )
            ),
      })
    );
  },
});

const Props = Schema.Struct({
  anchor: Schema.String,
  autoFocus: Schema.Boolean,
  sheet: Schema.Boolean,
  quote: Schema.String,
  draft: Schema.String,
  count: Schema.String,
  title: Schema.String,
  placeholder: Schema.String,
  label: Schema.String,
  remove: Schema.String,
  close: Schema.String,
});
export const NoteAction = UiSchema.TaggedEnum({
  Input: { value: Schema.String },
  Save: {},
  Remove: {},
  Close: {},
  Closed: {},
});
type H = Html.H<typeof NoteAction.Type>;
type Data = typeof Props.Type;

function editor(h: H, p: Data) {
  const field = h.textarea
    .attrs({
      "data-slot": "textarea",
      "aria-label": p.label,
      placeholder: p.placeholder,
      rows: "3",
      maxlength: String(MAX_HIGHLIGHT_NOTE_CHARS),
    })
    .class("highlight-note")
    .value(p.draft)
    .on("input", ({ value }) => NoteAction.Input({ value }))
    .on("blur", NoteAction.Save())
    .on(
      "keydown",
      ({ key, ctrl, meta, composing }) =>
        key === "Enter" && !composing && (meta || ctrl)
          ? NoteAction.Save()
          : undefined,
      { preventDefault: true }
    );
  const remove = h.button
    .attrs({ type: "button", "data-slot": "button" })
    .class(buttonVariants({ size: "sm", variant: "ghost" }), "highlight-remove")
    .on("click", NoteAction.Remove())
    .children(Icon(h, Trash), p.remove);
  const counter =
    p.count &&
    h.span
      .attr("aria-live", "polite")
      .class("fine-print tabular")
      .children(p.count);
  return h.div
    .class("column-gap")
    .children(field, h.div.class("row-apart").children(remove, counter));
}

const events = {
  RequestedOpen: () => undefined,
  RequestedClose: () => NoteAction.Close(),
  Settled: ({ open }: { open: boolean }) =>
    open ? undefined : NoteAction.Closed(),
};

function sheet(h: H, p: Data, open: boolean) {
  return Dialog(h, {
    props: { open, modal: true },
    onEmit: events,
    view: (d) => {
      const portal = d.portal(h.div);
      if (!portal) {
        return h.div.class("no-box").children();
      }
      const backdrop = d
        .backdrop(
          h.div
            .attr("data-slot", "sheet-overlay")
            .class(dialogBackdrop, "backdrop-light")
        )
        ?.children();
      const close = d
        .close(
          h.button
            .attrs({ "aria-label": p.close, "data-slot": "sheet-close" })
            .class("highlight-sheet-close")
        )
        .children(Icon(h, X, { class: "icon-md" }));
      const title = d
        .title(
          h.h2.attr("data-slot", "sheet-title").class("highlight-sheet-title")
        )
        .children(p.title);
      const quote = d
        .description(
          h.p
            .attr("data-slot", "sheet-description")
            .class("highlight-sheet-quote")
        )
        .children(p.quote);
      const popup = d
        .popup(
          h.div.attr("data-slot", "sheet-content").class("highlight-sheet")
        )
        .children(title, quote, editor(h, p), close);
      return portal.children(backdrop, popup);
    },
  });
}

/** A highlight's note, beside the passage or in a sheet on a small screen. */
export const HighlightNote = Html.component({
  name: "HighlightNote",
  props: Props,
  message: NoteAction,
  events: NoteAction,
  model: Schema.Boolean,
}).make({
  init: () => true,
  update: ($, action) => (action._tag === "Close" ? false : $.emit(action)),
  view: (h, open) => {
    const p = h.props;
    if (p.sheet) {
      return sheet(h, p, open);
    }
    return Popover(h, {
      props: {
        open,
        anchor: p.anchor,
        side: "bottom",
        sideOffset: 4,
        initialFocus: p.autoFocus,
      },
      onEmit: events,
      view: (d) => {
        const portal = d.portal(h.div);
        if (!portal) {
          return h.div.class("no-box").children();
        }
        const popup = d
          .popup(
            h.div
              .attrs({ "aria-label": p.label, "data-slot": "popover-content" })
              .class("highlight-popover")
          )
          .children(editor(h, p));
        return portal.children(d.positioner(h.div).children(popup));
      },
    });
  },
});
