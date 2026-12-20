import { useTranslations } from "@teak/i18n/react";
import {
  HIGHLIGHT_NOTE_COUNTER_FROM,
  highlightLength,
  MAX_HIGHLIGHT_NOTE_CHARS,
  MAX_HIGHLIGHTS_PER_CARD,
} from "@teak/shared/highlights/constants";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import { Popover } from "effect/ui/kit/Popover";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import { type RefObject, useId, useRef, useState } from "react";
import { Highlighter, Trash, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { dialogBackdrop } from "@/components/ui/dialogStyles";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { CardHighlight } from "@/hooks/useCardHighlights";
import {
  observeResize,
  resource,
  useElementScope,
  useScoped,
} from "@/lib/scoped";

const Select = UiSchema.TaggedEnum({
  Commit: {},
  Tip: { open: Schema.Boolean },
});
const Selection = Html.component({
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
      !p.sheet &&
        h.kbd
          .attrs({ "aria-hidden": "true", "data-slot": "kbd" })
          .class(
            "bg-muted text-muted-foreground pointer-events-none ml-0.5 inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm border px-1 font-sans text-[11px] leading-none font-medium select-none"
          )
          .children("H"),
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
                .positioner(
                  h.div.class(
                    "m-0 overflow-visible border-0 bg-transparent p-0"
                  )
                )
                .children(
                  tip
                    .popup(
                      h.div
                        .attr("data-slot", "tooltip-content")
                        .class(
                          "bg-foreground text-background w-fit origin-(--transform-origin) rounded-md px-3 py-1.5 text-xs text-balance transition-[opacity,scale] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
                        )
                    )
                    .children(
                      p.limit,
                      tip.arrow(
                        h.div.class(
                          "bg-foreground z-50 size-2.5 rotate-45 rounded-[2px] data-[side=bottom]:-top-1 data-[side=left]:-right-1 data-[side=right]:-left-1 data-[side=top]:-bottom-1"
                        )
                      )
                    )
                )
            ),
      })
    );
  },
});

export function HighlightButton({
  onClick,
  ...props
}: {
  disabled: boolean;
  onClick: () => void;
  sheet: boolean;
  left: number;
  top: number;
}) {
  const t = useTranslations("cardPreviews.highlights");
  return (
    <EffectView
      component={Selection}
      onEmit={onClick}
      props={{
        ...props,
        label: t("highlight"),
        limit: t("limitReached", { max: MAX_HIGHLIGHTS_PER_CARD }),
      }}
    />
  );
}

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
const Action = UiSchema.TaggedEnum({
  Input: { value: Schema.String },
  Save: {},
  Remove: {},
  Close: {},
  Closed: {},
});
type H = Html.H<typeof Action.Type>;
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
    .on("input", ({ value }) => Action.Input({ value }))
    .on("blur", Action.Save())
    .on(
      "keydown",
      ({ key, ctrl, meta, composing }) =>
        key === "Enter" && !composing && (meta || ctrl)
          ? Action.Save()
          : undefined,
      { preventDefault: true }
    );
  const remove = h.button
    .attrs({ type: "button", "data-slot": "button" })
    .class(
      buttonVariants({ size: "sm", variant: "ghost" }),
      "text-muted-foreground -ml-2"
    )
    .on("click", Action.Remove())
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
  RequestedClose: () => Action.Close(),
  Settled: ({ open }: { open: boolean }) =>
    open ? undefined : Action.Closed(),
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

const Note = Html.component({
  name: "HighlightNote",
  props: Props,
  message: Action,
  events: Action,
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

export function HighlightNote({
  anchor,
  rootRef,
  sheet: useSheet,
  highlight,
  onClose,
  onRemove,
  onSave,
}: {
  anchor: () => Range | null;
  rootRef: RefObject<HTMLElement | null>;
  sheet: boolean;
  highlight: CardHighlight;
  onClose: () => void;
  onRemove: () => void;
  onSave: (value: string) => void;
}) {
  const t = useTranslations("cardPreviews.highlights");
  const ui = useTranslations("ui");
  const anchorId = useId();
  // A real anchor follows the article on scroll. Recalculate its bounds
  // when the text reflows, without inserting anything in the text index.
  const track = useElementScope<HTMLSpanElement>(
    (element) => {
      const measure = () => {
        const bounds = rootRef.current?.getBoundingClientRect();
        const rect = anchor()?.getBoundingClientRect();
        if (!(bounds && rect)) {
          return;
        }
        Object.assign(element.style, {
          left: `${rect.left - bounds.left}px`,
          top: `${rect.top - bounds.top}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        });
      };
      measure();
      return observeResize(rootRef.current ?? element, measure);
    },
    [anchor, rootRef]
  );
  const [edited, setEdited] = useState<string | null>(null);
  const draft = edited ?? highlight.note ?? "";
  const latest = useRef({ draft, onSave });
  latest.current = { draft, onSave };
  useScoped(
    () => resource(() => () => latest.current.onSave(latest.current.draft)),
    []
  );
  const used = highlightLength(draft);
  const handle = (action: typeof Action.Type) => {
    switch (action._tag) {
      case "Input":
        latest.current.draft = action.value;
        setEdited(action.value);
        break;
      case "Save":
        onSave(latest.current.draft);
        break;
      case "Remove":
        onRemove();
        break;
      case "Closed":
        onClose();
        break;
      default:
        break;
    }
  };
  return (
    <>
      {!useSheet && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute"
          id={anchorId}
          ref={track}
        />
      )}
      <EffectView
        component={Note}
        onEmit={handle}
        props={{
          sheet: useSheet,
          anchor: anchorId,
          autoFocus: !highlight.note,
          quote: highlight.quote,
          draft,
          count:
            used > HIGHLIGHT_NOTE_COUNTER_FROM
              ? t("noteCount", { count: used, max: MAX_HIGHLIGHT_NOTE_CHARS })
              : "",
          title: t("highlight"),
          placeholder: t("notePlaceholder"),
          label: t("noteLabel"),
          remove: t("remove"),
          close: ui("close"),
        }}
      />
    </>
  );
}
