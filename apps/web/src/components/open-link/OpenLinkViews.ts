import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Globe } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { wordmark } from "@/components/wordmarkView";

const optional = Schema.NullOr(Schema.String);
const OpenOriginal = Schema.TaggedStruct("OpenOriginal", {});
const Check = UiSchema.TaggedEnum({
  IconFailed: { src: Schema.String },
  OpenOriginal: {},
});
export const CheckingLink = Html.component({
  name: "CheckingLink",
  props: Schema.Struct({
    checking: optional,
    icon: optional,
    original: optional,
    openOriginal: Schema.String,
    visible: Schema.Boolean,
  }),
  model: Schema.Struct({ failedIcon: optional }),
  message: Check,
  events: OpenOriginal,
}).make({
  init: () => ({ failedIcon: null }),
  update: {
    IconFailed: ($, { src }) => $.evolve({ failedIcon: src }),
    OpenOriginal: ($, event) => $.emit(event),
  },
  view: (h, state) => {
    const p = h.props;
    const favicon =
      p.icon && state.failedIcon !== p.icon
        ? h.img
            .attrs({
              src: p.icon,
              alt: "",
              width: "14",
              height: "14",
              decoding: "async",
              loading: "lazy",
            })
            .class("size-4 shrink-0 rounded-[3px]")
            .on("error", Check.IconFailed({ src: p.icon }))
        : Icon(h, Globe, { class: "text-muted-foreground size-4 shrink-0" });
    return h.main
      .class("bg-background flex min-h-dvh items-center justify-center p-4")
      .children(
        h.div
          .attr("aria-live", "polite")
          .class(
            "flex max-w-full flex-col items-center gap-3 text-center transition-opacity duration-150 ease-out",
            p.visible && p.checking ? "opacity-100" : "opacity-0"
          )
          .children(
            p.checking &&
              h.p
                .class(
                  "text-muted-foreground flex max-w-[80vw] min-w-0 items-center gap-2 text-sm"
                )
                .children(
                  favicon,
                  h.span.class("truncate").children(p.checking)
                ),
            p.original &&
              h.a
                .attrs({ href: p.original, rel: "noopener noreferrer" })
                .class("text-sm underline-offset-4 hover:underline")
                .on("click", Check.OpenOriginal(), { preventDefault: true })
                .children(p.openOriginal)
          )
      );
  },
});

const Home = UiSchema.TaggedEnum({ Preload: {}, Navigate: {} });
export const UnavailableCard = Html.component({
  name: "UnavailableCard",
  props: Schema.Struct({
    title: Schema.String,
    body: Schema.String,
    back: Schema.String,
  }),
  model: Schema.Struct({}),
  message: Home,
  events: Home,
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) =>
    h.main
      .class("bg-background flex min-h-dvh items-center justify-center p-6")
      .children(
        h.div
          .class("flex max-w-xs flex-col items-center gap-6 text-center")
          .children(
            wordmark(h, "text-foreground h-6 w-auto"),
            h.div
              .class("space-y-2")
              .children(
                h.h1
                  .class("text-foreground text-lg font-semibold")
                  .children(h.props.title),
                h.p
                  .class("text-muted-foreground text-base text-balance")
                  .children(h.props.body)
              ),
            h.a
              .attr("href", `${APP_BASE_PATH}/`)
              .class(buttonVariants({ className: "min-w-32", size: "lg" }))
              .on("focus", Home.Preload())
              .on("pointerenter", Home.Preload())
              .on(
                "click",
                ({ button, ctrl, shift, alt, meta }) =>
                  button !== 0 || ctrl || shift || alt || meta
                    ? undefined
                    : Home.Navigate(),
                { preventDefault: true }
              )
              .children(h.props.back)
          )
      ),
});
