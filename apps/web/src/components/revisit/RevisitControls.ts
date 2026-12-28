import "./revisit.css";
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
    return h.header.class("revisit-header").children(
      h.span.class("medium").children(p.title),
      p.progress
        ? h.div.class("row-wide").children(
            h.div
              .attr("aria-hidden", "true")
              .class("revisit-progress")
              .children(
                h.div
                  .class("revisit-progress-bar")
                  .style({ width: `${p.fraction * 100}%` })
              ),
            h.span.class("revisit-count").children(p.progress)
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
          "header-icon-button muted"
        )
        .on("click", Close.make({}))
        .children(Icon(h, X, { class: "icon-md" }))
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
      .class("revisit-action");
    const kbd = h.kbd.attr("data-slot", "kbd").class("revisit-action-key");
    return h.div.class("revisit-actions").children(
      button
        .class(buttonVariants({ size: "lg" }))
        .on("click", "archive")
        .children(
          p.pending
            ? Icon(h, LoaderCircle, { class: "spin" })
            : Icon(h, Archive),
          p.archive,
          kbd
            .class("revisit-action-key-on-primary")
            .children(Icon(h, ArrowLeft, { class: "icon-xs" }))
        ),
      button
        .class(buttonVariants({ size: "lg", variant: "outline" }))
        .on("click", "keep")
        .children(
          p.keep,
          kbd.children(Icon(h, ArrowRight, { class: "icon-xs" }))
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
        .class("revisit-notice")
        .children(h.div.class("revisit-loading"));
    }
    const button = h.button.attrs({ type: "button", "data-slot": "button" });
    const outline = button.class(buttonVariants({ variant: "outline" }));
    const done = outline.on("click", Message.Exit()).children(p.done);
    if (p.kind !== "finished") {
      return h.div
        .class("revisit-failed")
        .children(
          h.p.class("medium").children(p.title),
          p.kind === "error"
            ? outline
                .on("click", Message.Retry())
                .children(Icon(h, RotateCcw), p.retry)
            : done
        );
    }
    return h.div
      .class("revisit-done")
      .children(
        h.span
          .class("revisit-done-icon")
          .children(Icon(h, Check, { class: "icon-lg" })),
        h.div
          .class("stack-xs")
          .children(
            h.p.class("revisit-done-title").children(p.title),
            h.p.class("note").children(p.summary)
          ),
        h.div
          .class("wrap-centered")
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
