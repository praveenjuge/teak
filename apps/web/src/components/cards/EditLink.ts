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
import { updateCardField } from "@/hooks/useCardMutations";
import { writer } from "@/lib/appStore/ui";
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
    .class(
      "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 flex h-9 w-full min-w-0 rounded-full border bg-transparent px-3 py-1 text-base transition-[color,box-shadow] outline-none focus-visible:ring-[3px] md:text-sm"
    )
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
            .class("flex flex-col gap-2 text-center sm:text-left")
            .children(
              d
                .title(h.h2.class("pr-8 text-lg/none font-semibold"))
                .children(t("title")),
              d
                .description(h.p.class("text-muted-foreground text-sm"))
                .children(t("description"))
            );
          const field = h.div.class("space-y-2").children(
            h.label
              .attr("for", INPUT_ID)
              .class(
                "flex items-center gap-2 text-sm/none font-medium select-none"
              )
              .children(t("label")),
            d.initialFocus(address(h, value, error !== null)),
            error &&
              h.p
                .attrs({ id: `${INPUT_ID}-error`, role: "alert" })
                .class("text-destructive text-sm")
                .children(error)
          );
          const footer = h.div
            .class("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")
            .children(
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
            .class("space-y-5")
            .on("submit", Message.Submit(), { preventDefault: true })
            .children(field, footer);
          const close = d
            .close(
              button
                .attr("aria-label", tc("close"))
                .class(
                  "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring absolute top-3 right-3 flex size-7 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
                )
            )
            .children(Icon(h, X, { class: "size-4" }));
          const popup = d
            .popup(
              h.div
                .attr("data-slot", "dialog-content")
                .class(dialogPopup, "grid max-w-md gap-4 p-6")
            )
            .children(header, form, close);
          return h.div
            .class("contents")
            .children(
              d
                .portal(h.div)
                ?.children(
                  d.backdrop(
                    h.div.class(dialogBackdrop, "bg-black/50 dark:bg-black/80")
                  ),
                  d.viewport(h.div.class(dialogViewport)).children(popup)
                )
            );
        },
      });
    },
  })
  .pipe(Component.provide(SaveLink.layer));
