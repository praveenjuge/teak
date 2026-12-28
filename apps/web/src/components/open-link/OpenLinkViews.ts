import "./open-link.css";
import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Globe } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { wordmark } from "@/components/wordmarkView";
import { I18n } from "@/lib/i18n";
import {
  follow,
  link,
  linkMessages,
  navigationCommands,
} from "@/lib/navigation";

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
            .class("open-link-favicon")
            .on("error", Check.IconFailed({ src: p.icon }))
        : Icon(h, Globe, { class: "icon-md muted no-shrink" });
    return h.main.class("open-link-checking").children(
      h.div
        .attr("aria-live", "polite")
        .class(
          "open-link-column",
          p.visible && p.checking ? "is-visible" : "see-through"
        )
        .children(
          p.checking &&
            h.p
              .class("open-link-url")
              .children(favicon, h.span.class("one-line").children(p.checking)),
          p.original &&
            h.a
              .attrs({ href: p.original, rel: "noopener noreferrer" })
              .class("open-link-now")
              .on("click", Check.OpenOriginal(), { preventDefault: true })
              .children(p.openOriginal)
        )
    );
  },
});

const Message = UiSchema.TaggedEnum(linkMessages);

export const UnavailableCard = Html.component({
  name: "UnavailableCard",
  model: Schema.Null,
  message: Message,
  reads: { i18n: I18n },
})
  .make({
    init: () => null,
    update: ($, message) => $.run(follow(message)),
    view: (h) => {
      const t = h.reads.i18n.t("screens.openLink");
      return h.main.class("open-link-unavailable").children(
        h.div.class("status-screen-body").children(
          wordmark(h, "status-screen-logo"),
          h.div
            .class("stack")
            .children(
              h.h1.class("section-heading").children(t("unavailable")),
              h.p.class("lead").children(t("unavailableBody"))
            ),
          link(h, "/")
            .class(
              buttonVariants({ className: "status-screen-button", size: "lg" })
            )
            .children(t("backToTeak"))
        )
      );
    },
  })
  .pipe(Component.provide(navigationCommands));
