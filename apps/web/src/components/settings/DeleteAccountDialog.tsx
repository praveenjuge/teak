import { useTranslations } from "@teak/i18n/react";
import { type Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { CircleExclamationPoint, LoaderCircle, Trash, X } from "vadivam";
import { fire } from "../../lib/scoped";
import { buttonVariants } from "../ui/buttonVariants";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "../ui/dialogStyles";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";

interface DeleteAccountDialogProps {
  error: string | null;
  loading: boolean;
  onDelete: () => Effect.Effect<void>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}

const FORM_ID = "delete-account-form";
const Props = Schema.Struct({
  open: Schema.Boolean,
  loading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  title: Schema.String,
  description: Schema.String,
  errorTitle: Schema.String,
  phrase: Schema.String,
  before: Schema.String,
  after: Schema.String,
  cancel: Schema.String,
  submit: Schema.String,
  close: Schema.String,
  busy: Schema.String,
});
const Message = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  Submit: {},
  Close: {},
});
const Action = UiSchema.TaggedEnum({ Delete: {}, Close: {} });
type H = Html.H<typeof Message.Type>;

const canSubmit = (p: typeof Props.Type, value: string) =>
  p.open && !p.loading && value.trim().toLowerCase() === p.phrase.toLowerCase();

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

function confirmation(h: H, p: typeof Props.Type, value: string) {
  return h.div
    .class("min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-5")
    .children(
      p.error && errorAlert(h, p.errorTitle, p.error),
      h.form
        .attr("id", FORM_ID)
        .class("space-y-2")
        .on("submit", Message.Submit(), { preventDefault: true })
        .children(
          h.label
            .attrs({ for: "deleteConfirm", "data-slot": "label" })
            .class(
              "text-muted-foreground flex items-center gap-2 text-sm/none font-normal select-none"
            )
            .children(
              h.span.children(
                p.before,
                h.span.class("text-foreground font-medium").children(p.phrase),
                p.after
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

const DeleteDialog = Html.component({
  name: "DeleteAccountDialog",
  props: Props,
  model: Schema.Struct({ value: Schema.String }),
  message: Message,
  events: Action,
}).make({
  init: () => ({ value: "" }),
  onPropsChange: (next, prev) =>
    next.open !== prev.open || next.phrase !== prev.phrase
      ? Message.Typed({ value: "" })
      : undefined,
  update: {
    Typed: ($, { value }) => $.evolve({ value }),
    Close: ($) => $.emit(Action.Close()),
    Submit: ($) =>
      canSubmit($.props, $.model.value) ? $.emit(Action.Delete()) : $.model,
  },
  view: (h, { value }) => {
    const p = h.props;
    return Dialog(h, {
      props: { open: p.open, modal: true },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Message.Close(),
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
                  .children(p.title),
                dialog
                  .description(
                    h.p
                      .attr("data-slot", "dialog-description")
                      .class("text-muted-foreground text-sm leading-5")
                  )
                  .children(p.description)
              )
          );
        const footer = h.div
          .class("flex shrink-0 gap-3 px-6 pt-1 pb-6 *:flex-1")
          .children(
            dialog
              .close(h.button.class(buttonVariants({ variant: "outline" })))
              .children(p.cancel),
            h.button
              .attrs({
                type: "submit",
                form: FORM_ID,
                "data-slot": "button",
              })
              .disabled(!canSubmit(p, value))
              .class(buttonVariants({ variant: "destructive" }))
              .children(
                p.loading
                  ? h.span
                      .attrs({ role: "status", "aria-label": p.busy })
                      .children(
                        Icon(h, LoaderCircle, {
                          class: "size-4 animate-spin",
                        })
                      )
                  : p.submit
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
            h.span.class("sr-only").children(p.close)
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
                        confirmation(h, p, value),
                        footer,
                        close
                      )
                  )
              )
          );
      },
    });
  },
});

export function DeleteAccountDialog({
  open,
  onOpenChange,
  onDelete,
  error,
  loading,
}: DeleteAccountDialogProps) {
  const t = useTranslations("settings.deleteAccount");
  const tc = useTranslations("common");
  const ui = useTranslations("ui");
  const alert = useTranslations("settings.errorAlert");
  const [before, after = ""] = t
    .markup("confirmPrompt", { phrase: "{phrase}", strong: (text) => text })
    .split("{phrase}");
  return (
    <EffectView
      component={DeleteDialog}
      onEmit={(event) => {
        if (event._tag === "Close") {
          onOpenChange(false);
        } else if (open && !loading) {
          fire(onDelete());
        }
      }}
      props={{
        open,
        error,
        loading,
        before,
        after,
        phrase: t("confirmPhrase"),
        title: t("title"),
        description: t("description"),
        submit: t("submit"),
        errorTitle: alert("title"),
        cancel: tc("cancel"),
        close: tc("close"),
        busy: ui("loading"),
      }}
    />
  );
}
