import "./settings.css";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { CircleExclamationPoint } from "vadivam";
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
import { Icon } from "../ui/Icon";
import { inputClass } from "../ui/partStyles";
import { spinner } from "../ui/parts";
import { toast } from "../ui/toast";
import { type InitialFocus, settingsDialog } from "./settingsDialog";
import { dataRow, settingsCard } from "./settingsView";
import "@/lib/settingsEnglish";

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
    .class("delete-account-alert")
    .children(
      Icon(h, CircleExclamationPoint, { class: "delete-account-alert-icon" }),
      h.div
        .attr("data-slot", "alert-title")
        .class("delete-account-alert-title")
        .children(title),
      h.div
        .attr("data-slot", "alert-description")
        .class("delete-account-alert-text")
        .children(error)
    );
}

function confirmation(
  h: H,
  { failure, value }: Model,
  { t: translations }: Translations,
  initialFocus: InitialFocus
) {
  const t = translations("settings.deleteAccount");
  const [before, after = ""] = t
    .markup("confirmPrompt", { phrase: "{phrase}", strong: (text) => text })
    .split("{phrase}");
  return h.div.class("settings-dialog-body").children(
    failure &&
      errorAlert(h, translations("settings.errorAlert")("title"), failure),
    h.form
      .attr("id", FORM_ID)
      .class("stack")
      .on("submit", Message.Submitted(), { preventDefault: true })
      .children(
        h.label
          .attrs({ for: "deleteConfirm", "data-slot": "label" })
          .class("delete-account-label")
          .children(
            h.span.children(
              before,
              h.span.class("strong").children(t("confirmPhrase")),
              after
            )
          ),
        initialFocus(
          h.input.attrs({
            id: "deleteConfirm",
            "data-slot": "input",
            autocomplete: "off",
          })
        )
          .class(inputClass)
          .value(value)
          .on("input", ({ value }) => Message.Typed({ value }))
      )
  );
}

function dialog(h: H, model: Model, i18n: Translations) {
  const t = i18n.t("settings.deleteAccount");
  const common = i18n.t("common");
  return settingsDialog(
    h,
    {
      open: model.open,
      title: t("title"),
      description: t("description"),
      closeLabel: common("close"),
    },
    { close: () => Message.Closed() },
    (initialFocus) => [
      confirmation(h, model, i18n, initialFocus),
      h.div.class("settings-dialog-footer").children(
        h.button
          .attrs({ type: "button", "data-slot": "button" })
          .class(buttonVariants({ size: "sm", variant: "outline" }))
          .on("click", Message.Closed())
          .children(common("cancel")),
        h.button
          .attrs({ type: "submit", form: FORM_ID, "data-slot": "button" })
          .disabled(!canSubmit(model, t("confirmPhrase")))
          .class(buttonVariants({ size: "sm", variant: "destructive" }))
          .children(
            model.deleting ? spinner(h, i18n.t("ui")("loading")) : t("submit")
          )
      ),
    ]
  );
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
          label: t("title"),
          labelId: "danger-zone-title",
          action: h.button
            .attrs({
              "aria-label": t("action"),
              type: "button",
              "data-slot": "button",
            })
            .class(
              buttonVariants({ size: "sm", variant: "outline" }),
              "delete-account-open"
            )
            .on("click", Message.Opened())
            .children(i18n.t("common")("delete")),
        }),
        dialog(h, model, i18n)
      );
    },
  })
  .pipe(Component.provide(DeleteMyAccount.layer));
