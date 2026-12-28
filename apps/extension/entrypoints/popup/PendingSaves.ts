import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { MESSAGE_TYPES } from "../../types/messages";
import { causeMessage, isErrorAnswer, messageOf } from "./answers";
import { Extension } from "./Extension";
import { Button, I18n, translate } from "./view";

const PendingSavesMessage = UiSchema.TaggedEnum({
  ClickedDiscard: {},
  ClickedRetry: {},
  FinishedPending: {
    failed: Schema.Boolean,
    message: Schema.NullOr(Schema.String),
  },
});

class SendPending extends Command.Service<SendPending>()(
  "teak/extension/popup/SendPending",
  {
    args: { discard: Schema.Boolean },
    mode: "switch",
    success: PendingSavesMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return ({ discard }) =>
        extension
          .send({
            type: discard
              ? MESSAGE_TYPES.DISCARD_PENDING
              : MESSAGE_TYPES.RETRY_PENDING,
          })
          .pipe(
            Effect.match({
              onFailure: ({ cause }) =>
                PendingSavesMessage.FinishedPending({
                  failed: true,
                  message: causeMessage(cause),
                }),
              onSuccess: (answer) =>
                PendingSavesMessage.FinishedPending({
                  failed: isErrorAnswer(answer),
                  message: messageOf(answer),
                }),
            })
          );
    })
  );
}

export const PendingSaves = Html.component({
  message: PendingSavesMessage,
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  name: "PendingSaves",
  props: Schema.Struct({ count: Schema.Number, i18n: I18n }),
})
  .make({
    init: () => ({ error: null }),
    update: ($, message) =>
      PendingSavesMessage.match(message, {
        ClickedDiscard: () =>
          $.set({ error: null }).run(SendPending.make({ discard: true })),
        ClickedRetry: () =>
          $.set({ error: null }).run(SendPending.make({ discard: false })),
        FinishedPending: ({ failed, message: text }) =>
          $.set({
            error: failed
              ? (text ??
                translate(
                  $.props.i18n,
                  "extension.popup"
                )("pendingSavesFailed"))
              : null,
          }),
      }),
    view: (h, model) => {
      const t = translate(h.props.i18n, "extension.popup");
      const busy = h.isRunning(SendPending);
      return h.div.class("pending").children(
        h.div.class("pending-row").children(
          h.span
            .class("pending-text")
            .children(t("pendingSaves", { count: h.props.count })),
          Button(h, {
            class: "pending-button",
            size: "sm",
            variant: "ghost",
          })
            .disabled(busy)
            .on("click", PendingSavesMessage.ClickedDiscard())
            .children(t("discard")),
          Button(h, {
            class: "pending-button",
            size: "sm",
            variant: "outline",
          })
            .disabled(busy)
            .on("click", PendingSavesMessage.ClickedRetry())
            .children(t("retry"))
        ),
        model.error
          ? h.p
              .attr("role", "alert")
              .class("pending-error")
              .children(model.error)
          : null
      );
    },
  })
  .pipe(Component.provide(SendPending.layer));

export const PrivateSessionNotice = <M>(
  h: Html.H<M>,
  i18n: typeof I18n.Type,
  className?: string
) =>
  h.p
    .class("private-notice", className)
    .children(translate(i18n, "extension.popup")("privateSession"));
