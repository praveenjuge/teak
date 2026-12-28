import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/toast";
import { writer } from "@/lib/appStore/ui";
import { updateCardField } from "@/lib/cardMutations";
import { currentTranslations, I18n } from "@/lib/i18n";
import { serverErrorMessage } from "@/lib/serverErrors";

export const editedLinkUrl = (value: string): string | null => {
  const trimmed = value.trim();
  return isSafeExternalUrl(trimmed) ? trimmed : null;
};

const Message = UiSchema.TaggedEnum({
  Input: { value: Schema.String },
  Submit: {},
  Close: {},
  Closed: {},
  Failed: { error: Schema.String },
  Saved: {},
});
const Action = UiSchema.TaggedEnum({
  Close: {},
  /** It's off the page. */
  Closed: {},
});

class SaveLink extends Command.Service<SaveLink>()("cards/SaveLink", {
  args: { cardId: Schema.String, url: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const save = yield* writer(updateCardField);
      return ({ cardId, url }) =>
        save({ cardId, field: "url", value: url }).pipe(
          Effect.match({
            onFailure: (error) =>
              Message.Failed({
                error: serverErrorMessage(
                  words().t("errors"),
                  error,
                  words().t("cards.editLink")("failed")
                ),
              }),
            onSuccess: () => {
              toast.success(words().t("cards.editLink")("saved"));
              return Message.Saved();
            },
          })
        );
    })
  );
}

// One is on the page at a time.
const INPUT_ID = "edit-link";

function address(
  h: Html.H<typeof Message.Type>,
  value: string,
  invalid: boolean
) {
  const input = h.input
    .attrs({
      id: INPUT_ID,
      type: "url",
      dir: "ltr",
      inputmode: "url",
      autocomplete: "url",
      autocapitalize: "off",
      autocorrect: "off",
      spellcheck: "false",
      "data-slot": "input",
    })
    .class("input")
    .value(value)
    .on("input", ({ value }) => Message.Input({ value }));
  return invalid
    ? input.attrs({
        "aria-invalid": "true",
        "aria-describedby": `${INPUT_ID}-error`,
      })
    : input;
}

/** Changes the address of a saved link. */
export const EditLink = Html.component({
  name: "EditLink",
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    value: Schema.String,
  }),
  props: Schema.Struct({
    cardId: Schema.String,
    open: Schema.Boolean,
    url: Schema.String,
  }),
  message: Message,
  events: Action,
  reads: { i18n: I18n },
})
  .make({
    init: ({ props }) => ({ error: null, saving: false, value: props.url }),
    onPropsChange: (next, prev) =>
      next.open && !prev.open ? Message.Input({ value: next.url }) : undefined,
    update: {
      Input: ($, { value }) => $.evolve({ error: null, value }),
      Submit: ($) => {
        const { cardId, open, url: current } = $.props;
        if (!open || $.model.saving || !$.model.value.trim()) {
          return $.model;
        }
        const url = editedLinkUrl($.model.value);
        if (!url) {
          return $.evolve({
            error: $.reads.i18n.t("cards.editLink")("invalid"),
          });
        }
        return url === current
          ? $.emit(Action.Close())
          : $.evolve({ saving: true }).run(SaveLink.make({ cardId, url }));
      },
      Failed: ($, { error }) => $.evolve({ error, saving: false }),
      Saved: ($) => $.evolve({ saving: false }).emit(Action.Close()),
      Close: ($) => $.evolve({ error: null }).emit(Action.Close()),
      Closed: ($) => $.emit(Action.Closed()),
    },
    view: (h, { error, saving, value }) => {
      const { t: words } = h.reads.i18n;
      const t = words("cards.editLink");
      const tc = words("common");
      return Dialog(h, {
        props: { open: h.props.open },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => Message.Close(),
          Settled: ({ open }) => (open ? undefined : Message.Closed()),
        },
        view: (d) => {
          const button = h.button.attr("type", "button");
          const header = h.div
            .class("dialog-header")
            .children(
              d
                .title(h.h2.class("dialog-title-beside-close"))
                .children(t("title")),
              d.description(h.p.class("note")).children(t("description"))
            );
          const field = h.div.class("stack").children(
            h.label
              .attr("for", INPUT_ID)
              .class("field-label")
              .children(t("label")),
            d.initialFocus(address(h, value, error !== null)),
            error &&
              h.p
                .attrs({ id: `${INPUT_ID}-error`, role: "alert" })
                .class("error-text")
                .children(error)
          );
          const footer = h.div.class("dialog-footer").children(
            d
              .close(button.class(buttonVariants({ variant: "outline" })))
              .children(tc("cancel")),
            h.button
              .attr("type", "submit")
              .class(buttonVariants())
              .disabled(saving || !value.trim())
              .children(saving ? tc("saving") : tc("save"))
          );
          const form = h.form
            .attr("novalidate", "")
            .class("stack-xl")
            .on("submit", Message.Submit(), { preventDefault: true })
            .children(field, footer);
          const close = d
            .close(button.attr("aria-label", tc("close")).class("dialog-close"))
            .children(Icon(h, X, { class: "icon-md" }));
          const popup = d
            .popup(
              h.div
                .attr("data-slot", "dialog-content")
                .class(dialogPopup, "dialog-form")
            )
            .children(header, form, close);
          return h.div
            .class("no-box")
            .children(
              d
                .portal(h.div)
                ?.children(
                  d.backdrop(h.div.class(dialogBackdrop, "backdrop-dark")),
                  d.viewport(h.div.class(dialogViewport)).children(popup)
                )
            );
        },
      });
    },
  })
  .pipe(Component.provide(SaveLink.layer));
