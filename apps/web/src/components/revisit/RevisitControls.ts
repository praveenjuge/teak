import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiSchema from "effect/ui/UiSchema";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Check,
  LoaderCircle,
  RotateCcw,
  X,
} from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";

const Close = Schema.TaggedStruct("Close", {});
export const DeckHeader = Html.component({
  name: "RevisitHeader",
  props: Schema.Struct({
    title: Schema.String,
    close: Schema.String,
    progress: Schema.NullOr(Schema.String),
    fraction: Schema.Number,
  }),
  model: Schema.Null,
  message: Close,
  events: Close,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const p = h.props;
    return h.header
      .class("flex items-center justify-between gap-3 px-4 py-3 sm:px-6")
      .children(
        h.span.class("font-medium").children(p.title),
        p.progress
          ? h.div.class("flex items-center gap-3").children(
              h.div
                .attr("aria-hidden", "true")
                .class("bg-muted h-1 w-24 overflow-hidden rounded-full sm:w-40")
                .children(
                  h.div
                    .class(
                      "bg-primary h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
                    )
                    .style({ width: `${p.fraction * 100}%` })
                ),
              h.span
                .class("text-muted-foreground text-sm tabular-nums")
                .children(p.progress)
            )
          : h.span,
        h.button
          .attrs({
            "aria-label": p.close,
            type: "button",
            "data-slot": "button",
          })
          .class(
            buttonVariants({ size: "icon", variant: "ghost" }),
            "text-muted-foreground size-9"
          )
          .on("click", Close.make({}))
          .children(Icon(h, X, { class: "size-4" }))
      );
  },
});

const Action = Schema.Literals(["archive", "keep"]);
export const DeckActions = Html.component({
  name: "RevisitActions",
  props: Schema.Struct({
    archive: Schema.String,
    keep: Schema.String,
    pending: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Action,
  events: Action,
}).make({
  init: () => null,
  update: ($, event) => ($.props.pending ? null : $.emit(event)),
  view: (h) => {
    const p = h.props;
    // Not `disabled`, which would drop focus from the button just pressed and
    // leave the deck deaf to its keys.
    const button = h.button
      .attrs({
        "aria-disabled": p.pending ? "true" : undefined,
        "data-slot": "button",
        type: "button",
      })
      .class("aria-disabled:cursor-default aria-disabled:opacity-50");
    const kbd = h.kbd
      .attr("data-slot", "kbd")
      .class(
        "fallback:bg-muted fallback:text-muted-foreground fallback:font-sans pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm border px-1 text-[11px] leading-none font-medium select-none max-sm:hidden"
      );
    return h.div.class("flex gap-3").children(
      button
        .class(buttonVariants({ size: "lg" }))
        .on("click", "archive")
        .children(
          p.pending
            ? Icon(h, LoaderCircle, { class: "animate-spin" })
            : Icon(h, Archive),
          p.archive,
          kbd
            .class(
              "bg-primary-foreground/20 text-primary-foreground border-transparent"
            )
            .children(Icon(h, ArrowLeft, { class: "size-3" }))
        ),
      button
        .class(buttonVariants({ size: "lg", variant: "outline" }))
        .on("click", "keep")
        .children(
          p.keep,
          kbd.children(Icon(h, ArrowRight, { class: "size-3" }))
        )
    );
  },
});

const buttons = { Exit: {}, More: {}, Retry: {} };
const EndAction = UiSchema.TaggedEnum(buttons);
const Message = UiSchema.TaggedEnum({ ...buttons, Focused: {} });
const more = Html.ref("RevisitMore", "button");
export const DeckNotice = Html.component({
  name: "RevisitNotice",
  props: Schema.Struct({
    kind: Schema.Literals(["loading", "error", "empty", "finished"]),
    title: Schema.String,
    retry: Schema.String,
    done: Schema.String,
    summary: Schema.String,
    more: Schema.String,
  }),
  model: Schema.Null,
  message: Message,
  events: EndAction,
}).make({
  init: ($) =>
    $.props.kind === "finished"
      ? $.set(null).run(HtmlCommand.focus(more, () => Message.Focused()))
      : null,
  update: ($, event) => (event._tag === "Focused" ? null : $.emit(event)),
  view: (h) => {
    const p = h.props;
    if (p.kind === "loading") {
      return h.div
        .attrs({ "aria-label": p.title, role: "status" })
        .class("flex w-full max-w-md flex-col items-center gap-6")
        .children(
          h.div.class(
            "bg-muted h-[min(26rem,var(--revisit-card-height))] w-full animate-pulse rounded-2xl motion-reduce:animate-none"
          )
        );
    }
    const button = h.button.attrs({ type: "button", "data-slot": "button" });
    const outline = button.class(buttonVariants({ variant: "outline" }));
    const done = outline.on("click", Message.Exit()).children(p.done);
    if (p.kind !== "finished") {
      return h.div
        .class("flex flex-col items-center gap-3 text-center")
        .children(
          h.p.class("font-medium").children(p.title),
          p.kind === "error"
            ? outline
                .on("click", Message.Retry())
                .children(Icon(h, RotateCcw), p.retry)
            : done
        );
    }
    return h.div
      .class("flex flex-col items-center gap-4 text-center")
      .children(
        h.span
          .class(
            "bg-primary/10 text-primary flex size-12 items-center justify-center rounded-full"
          )
          .children(Icon(h, Check, { class: "size-5" })),
        h.div
          .class("space-y-1")
          .children(
            h.p.class("text-xl font-semibold").children(p.title),
            h.p.class("text-muted-foreground text-sm").children(p.summary)
          ),
        h.div
          .class("flex flex-wrap justify-center gap-2")
          .children(
            button
              .ref(more)
              .class(buttonVariants({}))
              .on("click", Message.More())
              .children(p.more),
            done
          )
      );
  },
});
