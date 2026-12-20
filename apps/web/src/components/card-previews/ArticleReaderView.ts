import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Globe } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";

export const READING_COLUMN = "mx-auto w-full max-w-[68ch]";
const optionalText = Schema.NullOr(Schema.String);
const lines = [
  "w-full",
  "w-11/12",
  "w-full",
  "w-10/12",
  "w-full",
  "w-9/12",
  "w-full",
  "w-2/3",
];

export const ArticleSkeleton = Html.component({
  name: "ArticleSkeleton",
  props: Schema.Struct({ label: Schema.String, note: optionalText }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const skeleton = (size: string) =>
      h.div
        .attrs({ "aria-hidden": "true", "data-slot": "skeleton" })
        .class("bg-accent fallback:rounded-md animate-pulse", size);
    return h.div
      .attrs({ "aria-label": h.props.label, role: "status" })
      .class(READING_COLUMN, "flex flex-col gap-3")
      .children(
        skeleton("h-4 w-48"),
        skeleton("mt-3 h-8 w-11/12"),
        skeleton("h-8 w-3/5"),
        h.div
          .class("mt-6 flex flex-col gap-3")
          .children(lines.map((width) => skeleton(`h-4 ${width}`))),
        h.props.note &&
          h.p.class("text-muted-foreground mt-4 text-sm").children(h.props.note)
      );
  },
});

const Retry = Schema.TaggedStruct("Retry", {});
export const ArticleMessage = Html.component({
  name: "ArticleMessage",
  props: Schema.Struct({
    message: Schema.String,
    retry: optionalText,
    disabled: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Retry,
  events: Retry,
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.div
      .attr("role", "status")
      .class(READING_COLUMN, "flex flex-col items-start gap-2 py-8")
      .children(
        h.p.class("text-muted-foreground text-sm").children(h.props.message),
        h.props.retry &&
          h.button
            .attrs({ type: "button", "data-slot": "button" })
            .disabled(h.props.disabled)
            .class(
              buttonVariants({ size: "sm", variant: "link" }),
              "h-auto px-0"
            )
            .on("click", { _tag: "Retry" })
            .children(h.props.retry)
      ),
});

export const ArticleHeading = Html.component({
  name: "ArticleHeading",
  props: Schema.Struct({
    title: optionalText,
    host: optionalText,
    icon: optionalText,
    facts: Schema.Array(Schema.String),
  }),
  model: optionalText,
  message: Schema.TaggedStruct("IconFailed", { src: Schema.String }),
}).make({
  init: () => null,
  update: (_, message) => message.src,
  view: (h, failed) => {
    const { icon, host, title, facts } = h.props;
    const favicon =
      icon && failed !== icon
        ? h.img
            .attrs({
              alt: "",
              decoding: "async",
              height: "14",
              loading: "lazy",
              src: icon,
              width: "14",
            })
            .class("fallback:size-3.5 fallback:rounded-[3px] shrink-0")
            .on("error", { _tag: "IconFailed", src: icon })
        : Icon(h, Globe, {
            class: "text-muted-foreground fallback:size-3.5 shrink-0",
          });
    return h.div
      .class("contents")
      .children(
        h.header
          .class(
            "text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm"
          )
          .children(
            facts.map((fact, index) =>
              h.span
                .class("inline-flex min-w-0 items-center gap-1.5")
                .children(
                  index > 0 && h.span.attr("aria-hidden", "true").children("·"),
                  index === 0 && host && favicon,
                  h.span.class("truncate").children(fact)
                )
            )
          ),
        title &&
          h.h1
            .class(
              "mt-4 text-2xl leading-tight font-semibold tracking-tight text-balance md:text-3xl"
            )
            .attr("dir", "auto")
            .children(title)
      );
  },
});

const Open = Schema.TaggedStruct("Open", {});
export const ArticleFooter = Html.component({
  name: "ArticleFooter",
  props: Schema.Struct({
    shortened: optionalText,
    savedFrom: Schema.String,
    href: optionalText,
    archived: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Open,
  events: Open,
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { shortened, savedFrom, href, archived } = h.props;
    const [before, link, after] = savedFrom.split("{link}");
    return h.footer
      .class(
        "border-border/70 text-muted-foreground mt-12 flex flex-col gap-1 border-t pt-4 text-sm"
      )
      .children(
        shortened && h.p.children(shortened),
        h.p.children(
          before,
          h.a
            .class(
              "text-foreground font-medium underline decoration-1 underline-offset-4"
            )
            .attrs({
              href: href ?? undefined,
              rel: "noopener noreferrer",
              target: "_blank",
            })
            .on(
              "click",
              ({ button, alt, shift }) =>
                archived && button === 0 && !alt && !shift
                  ? { _tag: "Open" }
                  : undefined,
              { preventDefault: true }
            )
            .children(link),
          after
        )
      );
  },
});
