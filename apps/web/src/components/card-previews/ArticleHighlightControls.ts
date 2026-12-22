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
        !p.sheet && "shadow-md disabled:pointer-events-auto!"
      )
      .disabled(p.disabled)
      // Preserve the range until the click can use it.
      .on("mousedown", () => undefined, { preventDefault: "always" })
      .on("click", Select.Commit());
    const content = [
      Icon(h, Highlighter),
      p.label,
      !p.sheet && kbd(h, "H", "ml-0.5"),
    ];
    if (p.sheet) {
      return h.div
        .class(
          "bg-background/95 sticky bottom-0 z-20 -mx-5 mt-6 flex h-12 items-center justify-center border-t px-5 pb-[env(safe-area-inset-bottom)] backdrop-blur"
        )
        .children(button.children(content));
    }
    const position = h.div
      .class("absolute z-20")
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
            .class("contents")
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
    .class(
      "border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30 dark:aria-invalid:ring-destructive/40 w-full rounded-xl border px-3 py-2 text-base focus-visible:ring-[3px] md:text-sm flex field-sizing-content bg-transparent transition-[color,box-shadow] outline-none disabled:cursor-not-allowed disabled:opacity-50 max-h-48 min-h-[4.5rem] resize-none overflow-y-auto"
    )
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
    .class(
      buttonVariants({ size: "sm", variant: "ghost" }),
      "text-muted-foreground -ml-2"
    )
    .on("click", NoteAction.Remove())
    .children(Icon(h, Trash), p.remove);
  const counter =
    p.count &&
    h.span
      .attr("aria-live", "polite")
      .class("text-muted-foreground text-xs tabular-nums")
      .children(p.count);
  return h.div
    .class("flex flex-col gap-2")
    .children(
      field,
      h.div
        .class("flex items-center justify-between gap-2")
        .children(remove, counter)
    );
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
        return h.div.class("contents").children();
      }
      const backdrop = d
        .backdrop(
          h.div
            .attr("data-slot", "sheet-overlay")
            .class(dialogBackdrop, "bg-black/40")
        )
        ?.children();
      const close = d
        .close(
          h.button
            .attrs({ "aria-label": p.close, "data-slot": "sheet-close" })
            .class(
              "ring-offset-background focus:ring-ring absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none"
            )
        )
        .children(Icon(h, X, { class: "size-4" }));
      const title = d
        .title(
          h.h2
            .attr("data-slot", "sheet-title")
            .class("text-foreground pr-8 font-semibold")
        )
        .children(p.title);
      const quote = d
        .description(
          h.p
            .attr("data-slot", "sheet-description")
            .class(
              "text-muted-foreground line-clamp-3 border-l-2 border-[var(--highlight-active)] pl-3 text-sm"
            )
        )
        .children(p.quote);
      const popup = d
        .popup(
          h.div
            .attr("data-slot", "sheet-content")
            .class(
              "bg-background fixed inset-x-0 bottom-0 flex h-auto flex-col gap-3 border-t px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-lg transition-transform duration-200 ease-in-out outline-none data-starting-style:translate-y-full data-ending-style:translate-y-full motion-reduce:transition-none"
            )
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
          return h.div.class("contents").children();
        }
        const popup = d
          .popup(
            h.div
              .attrs({ "aria-label": p.label, "data-slot": "popover-content" })
              .class(
                "bg-popover text-popover-foreground w-80 origin-(--transform-origin) rounded-md border p-3 shadow-md outline-hidden transition-[opacity,scale] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none"
              )
          )
          .children(editor(h, p));
        return portal.children(d.positioner(h.div).children(popup));
      },
    });
  },
});
