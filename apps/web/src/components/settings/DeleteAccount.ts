import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { CircleExclamationPoint, Trash, X } from "vadivam";
import {
  deleteAccountAndLeave,
  LEAVE_AFTER_DELETION_URL,
} from "@/lib/accountDeletion";
import { v1Mutation } from "@/lib/appQueries";
import { detached, writer } from "@/lib/appStore/ui";
import { currentTranslations, I18n, type Translations } from "@/lib/i18n";
import { serverErrorMessage } from "@/lib/serverErrors";
import { signOut } from "@/lib/sign-out-client";
import { buttonVariants } from "../ui/buttonVariants";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "../ui/dialogStyles";
import { Icon } from "../ui/Icon";
import { toast } from "../ui/toast";
import { dataRow, settingsCard, spinner } from "./settingsView";

const FORM_ID = "delete-account-form";
const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Typed: { value: Schema.String },
  Submitted: {},
  Deleted: {},
  Failed: { message: Schema.String },
});
type H = Html.H<typeof Message.Type>;

const Model = Schema.Struct({
  deleting: Schema.Boolean,
  failure: Schema.NullOr(Schema.String),
  open: Schema.Boolean,
  value: Schema.String,
});
type Model = typeof Model.Type;

class DeleteMyAccount extends Command.Service<DeleteMyAccount>()(
  "settings/DeleteMyAccount",
  { success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const send = yield* writer(v1Mutation("deleteMe"));
      return () =>
        deleteAccountAndLeave({
          deleteAccount: send({}),
          leave: () => window.location.assign(LEAVE_AFTER_DELETION_URL),
          onDeleted: () =>
            toast.success(words().t("app.settings")("deletionRequested")),
          signOut,
        }).pipe(
          // Leaving the page mustn't stop the sign-out that follows.
          detached,
          Effect.match({
            onFailure: (error) => {
              captureClientException(error, { operation: "account.delete" });
              const { t } = words();
              return Message.Failed({
                message: serverErrorMessage(
                  t("errors"),
                  error,
                  t("hooks.settings")("deleteAccountFailed")
                ),
              });
            },
            onSuccess: () => Message.Deleted(),
          })
        );
    })
  );
}

const canSubmit = ({ deleting, open, value }: Model, phrase: string) =>
  open && !deleting && value.trim().toLowerCase() === phrase.toLowerCase();

function errorAlert(h: H, title: string, error: string) {
  return h.div
    .attrs({ role: "alert", "data-slot": "alert" })
    .class(
      "bg-card text-destructive grid w-full grid-cols-[1rem_1fr] items-start gap-x-3 gap-y-0.5 rounded-2xl border px-4 py-3 text-sm"
    )
    .children(
      Icon(h, CircleExclamationPoint, { class: "size-4 translate-y-0.5" }),
      h.div
        .attr("data-slot", "alert-title")
        .class("line-clamp-1 min-h-4 font-medium tracking-tight")
        .children(title),
      h.div
        .attr("data-slot", "alert-description")
        .class("text-destructive/90 col-start-2")
        .children(error)
    );
}

function confirmation(
  h: H,
  { failure, value }: Model,
  { t: translations }: Translations
) {
  const t = translations("settings.deleteAccount");
  const [before, after = ""] = t
    .markup("confirmPrompt", { phrase: "{phrase}", strong: (text) => text })
    .split("{phrase}");
  return h.div
    .class("min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-5")
    .children(
      failure &&
        errorAlert(h, translations("settings.errorAlert")("title"), failure),
      h.form
        .attr("id", FORM_ID)
        .class("space-y-2")
        .on("submit", Message.Submitted(), { preventDefault: true })
        .children(
          h.label
            .attrs({ for: "deleteConfirm", "data-slot": "label" })
            .class(
              "text-muted-foreground flex items-center gap-2 text-sm/none font-normal select-none"
            )
            .children(
              h.span.children(
                before,
                h.span
                  .class("text-foreground font-medium")
                  .children(t("confirmPhrase")),
                after
              )
            ),
          h.input
            .attrs({
              id: "deleteConfirm",
              "data-slot": "input",
              autocomplete: "off",
            })
            .class(
              "border-input selection:bg-primary selection:text-primary-foreground dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 flex h-9 w-full min-w-0 rounded-full border bg-transparent px-3 py-1 text-base transition-[color,box-shadow] outline-none focus-visible:ring-[3px] md:text-sm"
            )
            .value(value)
            .on("input", ({ value }) => Message.Typed({ value }))
        )
    );
}

function dialog(h: H, model: Model, i18n: Translations) {
  const t = i18n.t("settings.deleteAccount");
  const common = i18n.t("common");
  return Dialog(h, {
    props: { open: model.open, modal: true },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => Message.Closed(),
      Settled: () => undefined,
    },
    view: (dialog) => {
      const header = h.div
        .class("shrink-0 px-6 pt-6 pb-5")
        .children(
          h.span
            .class(
              "border-destructive/20 bg-destructive/5 text-destructive flex size-10 items-center justify-center rounded-xl border shadow-xs"
            )
            .children(Icon(h, Trash, { class: "size-4" })),
          h.div
            .class("mt-4 space-y-1 pr-8")
            .children(
              dialog
                .title(
                  h.h2
                    .attr("data-slot", "dialog-title")
                    .class("text-base leading-6 font-semibold")
                )
                .children(t("title")),
              dialog
                .description(
                  h.p
                    .attr("data-slot", "dialog-description")
                    .class("text-muted-foreground text-sm leading-5")
                )
                .children(t("description"))
            )
        );
      const footer = h.div
        .class("flex shrink-0 gap-3 px-6 pt-1 pb-6 *:flex-1")
        .children(
          dialog
            .close(h.button.class(buttonVariants({ variant: "outline" })))
            .children(common("cancel")),
          h.button
            .attrs({
              type: "submit",
              form: FORM_ID,
              "data-slot": "button",
            })
            .disabled(!canSubmit(model, t("confirmPhrase")))
            .class(buttonVariants({ variant: "destructive" }))
            .children(
              model.deleting ? spinner(h, i18n.t("ui")("loading")) : t("submit")
            )
        );
      const close = dialog
        .close(
          h.button
            .attr("data-slot", "dialog-close")
            .class(
              "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring/50 absolute top-4 right-4 inline-flex size-8 items-center justify-center rounded-full transition-colors outline-none focus-visible:ring-[3px]"
            )
        )
        .children(
          Icon(h, X, { class: "size-4" }),
          h.span.class("sr-only").children(common("close"))
        );
      return h.div
        .class("contents")
        .children(
          dialog
            .portal(h.div)
            ?.children(
              dialog.backdrop(
                h.div
                  .attr("data-slot", "dialog-overlay")
                  .class(
                    dialogBackdrop,
                    "bg-black/40 backdrop-blur-[2px] dark:bg-black/70"
                  )
              ),
              dialog
                .viewport(h.div.class(dialogViewport))
                .children(
                  dialog
                    .popup(
                      h.div
                        .attr("data-slot", "dialog-content")
                        .class(
                          dialogPopup,
                          "flex max-h-[min(88dvh,44rem)] flex-col overflow-hidden shadow-2xl sm:max-w-md"
                        )
                    )
                    .children(
                      header,
                      confirmation(h, model, i18n),
                      footer,
                      close
                    )
                )
            )
        );
    },
  });
}

/** Deletes the account, once its phrase is typed out. */
export const DeleteAccount = Html.component({
  name: "DeleteAccount",
  model: Model,
  message: Message,
  reads: { i18n: I18n },
})
  .make({
    init: () => ({ deleting: false, failure: null, open: false, value: "" }),
    update: {
      Opened: ($) => $.evolve({ failure: null, open: true, value: "" }),
      Closed: ($) => $.evolve({ open: false }),
      Typed: ($, { value }) => $.evolve({ value }),
      Submitted: ($) =>
        canSubmit(
          $.model,
          $.reads.i18n.t("settings.deleteAccount")("confirmPhrase")
        )
          ? $.evolve({ deleting: true, failure: null }).run(
              DeleteMyAccount.make()
            )
          : $.model,
      Deleted: ($) => $.evolve({ deleting: false, open: false }),
      Failed: ($, { message }) =>
        $.evolve({ deleting: false, failure: message }),
    },
    view: (h, model) => {
      const { i18n } = h.reads;
      const t = i18n.t("settings.dangerZone");
      return settingsCard(
        h,
        "danger-zone",
        dataRow(h, {
          label: h.span.class("text-destructive").children(t("title")),
          labelId: "danger-zone-title",
          action: h.button
            .attrs({ type: "button", "data-slot": "button" })
            .class(
              buttonVariants({ size: "sm", variant: "outline" }),
              "border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
            )
            .on("click", Message.Opened())
            .children(t("action")),
        }),
        dialog(h, model, i18n)
      );
    },
  })
  .pipe(Component.provide(DeleteMyAccount.layer));
