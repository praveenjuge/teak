import "./settings.css";
import type { V1Result } from "@teak/api/operations";
import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Switch } from "effect/ui/kit/Switch";
import * as UiSchema from "effect/ui/UiSchema";
import { Copy, Mail } from "vadivam";
import { v1Mutation } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { shareQuery, writer } from "@/lib/appStore/ui";
import { isRateLimitError } from "@/lib/cardErrors";
import { CopyText } from "@/lib/clipboardCommand";
import { clock } from "@/lib/clock";
import { I18n } from "@/lib/i18n";
import { accountQueries } from "@/lib/queries/account";
import { buttonVariants } from "../ui/buttonVariants";
import { Icon } from "../ui/Icon";
import { spinner } from "../ui/parts";
import { formatRelativeTime } from "./importExportFormat";
import { dataRow, iconTile, settingsCard } from "./settingsView";
import "@/lib/settingsEnglish";

export const EmailSaving = shareQuery(
  "EmailSaving",
  accountQueries.emailSaving()
);

const Message = UiSchema.TaggedEnum({
  Toggled: { enabled: Schema.Boolean },
  ClickedCopy: {},
  Changed: {},
  FailedChange: { reason: Schema.Literals(["rateLimited", "genericError"]) },
  Ticked: { now: Schema.Number },
});

export class SetEmailSaving extends Command.Service<SetEmailSaving>()(
  "settings/SetEmailSaving",
  { args: { enabled: Schema.Boolean }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      writer(v1Mutation("setEmailSaving")),
      (send) =>
        ({ enabled }) =>
          send({ body: { enabled } }).pipe(
            Effect.match({
              onSuccess: () => Message.Changed(),
              onFailure: (error) =>
                Message.FailedChange({
                  reason: isRateLimitError(error)
                    ? "rateLimited"
                    : "genericError",
                }),
            })
          )
    )
  );
}

const senderKey = (state: V1Result<"getEmailSaving"> | null | undefined) => {
  if (!state) {
    return null;
  }
  if (state.enabled) {
    return state.senderVerified ? "sendFrom" : "unverified";
  }
  return state.senderVerified ? null : "verifyToTurnOn";
};

/** Save by email: its switch, address and who may send to it. */
export const EmailSection = Html.component({
  name: "EmailSaving",
  model: Schema.Struct({
    failure: Schema.NullOr(Schema.Literals(["rateLimited", "genericError"])),
    now: Schema.NullOr(Schema.Number),
    turning: Schema.NullOr(Schema.Boolean),
  }),
  message: Message,
  reads: { i18n: I18n, state: EmailSaving },
})
  .make({
    init: () => ({ failure: null, now: null, turning: null }),
    update: {
      Toggled: ($, { enabled }) =>
        $.model.turning === null
          ? $.evolve({ failure: null, turning: enabled }).run(
              SetEmailSaving.make({ enabled })
            )
          : $.model,
      ClickedCopy: ($) => {
        const state = dataOf($.reads.state);
        const t = $.reads.i18n.t("settings.inboundEmail");
        return state?.enabled
          ? $.run(
              CopyText.make({
                text: state.address,
                copied: t("addressCopied"),
                failed: t("copyFailed"),
              })
            )
          : $.model;
      },
      Changed: ($) => $.evolve({ turning: null }),
      FailedChange: ($, { reason }) =>
        $.evolve({ failure: reason, turning: null }),
      Ticked: ($, { now }) => $.evolve({ now }),
    },
    view: (h, { failure, now, turning }) => {
      const { intl, t: translations } = h.reads.i18n;
      const t = translations("settings.inboundEmail");
      const title = translations("settings.integrations")("saveByEmailTitle");
      const copyLabel = t("copyAddress");
      const state = dataOf(h.reads.state);
      const sender = state?.sender ?? "";
      const address = state?.enabled ? state.address : null;
      const loading = state === undefined ? t("loading") : null;
      const disabled =
        !(state && (state.enabled || state.senderVerified)) || turning !== null;
      const busy = turning === null ? null : t(turning ? "turnOn" : "turnOff");
      const key = senderKey(state);
      // Split the translated sentence around a known placeholder. Render the
      // actual address as a text node, independently of the localized markup.
      const senderText = key
        ? t.markup(key, { sender: "{sender}", strong: (text) => text })
        : "";
      const last =
        state?.enabled && state.lastReceivedAt !== null
          ? t("lastReceived", {
              when: formatRelativeTime(
                state.lastReceivedAt,
                now ?? state.lastReceivedAt,
                translations("settings.format"),
                intl
              ),
            })
          : null;
      const checked = address !== null;
      const [before, after] = senderText.split("{sender}");
      const senderLine = h.span.children(
        before,
        h.span.class("medium").children(sender),
        after
      );
      const at = address?.lastIndexOf("@") ?? -1;
      const middle = at > 0 ? at : Math.ceil((address?.length ?? 0) / 2);
      const control = loading
        ? h.span
            .attrs({ "aria-busy": "true", role: "status" })
            .class("switch-skeleton")
            .children(h.span.class("visually-hidden").children(loading))
        : Switch(h, {
            props: { checked, disabled },
            onToggle: (next) => Message.Toggled({ enabled: next.checked }),
            view: (parts) =>
              parts
                .root(
                  h.button
                    .attr("aria-label", title)
                    .class("switch", checked ? "dot-primary" : "switch-off")
                )
                .children(
                  parts.thumb(
                    h.span.class("switch-thumb", checked && "switch-thumb-on")
                  )
                ),
          });
      const row = dataRow(h, {
        icon: iconTile(h, Mail, "settings-tile-email"),
        label: title,
        labelId: "save-by-email-title",
        description: !checked && senderText ? senderLine : t("intro"),
        action: [busy && spinner(h, busy), control],
      });
      const addressRow =
        address &&
        h.div.class("email-address-row").children(
          h.span
            .attrs({ "data-slot": "inbound-address", title: address })
            .class("email-address")
            .children(
              h.span
                .class("truncate-in-row")
                .children(address.slice(0, middle)),
              h.span.class("no-shrink").children(address.slice(middle))
            ),
          h.button
            .attrs({
              "aria-label": copyLabel,
              type: "button",
              "data-slot": "button",
            })
            .class(buttonVariants({ size: "sm", variant: "outline" }))
            .on("click", Message.ClickedCopy())
            .children(Icon(h, Copy), translations("common")("copy"))
        );
      return settingsCard(
        h,
        "save-by-email",
        row,
        addressRow,
        checked &&
          h.p.class("email-note").children(
            senderLine,
            last &&
              // On a line of its own, so the page doesn't move when the
              // browser's clock gives it a longer time.
              h.span.class(now === null && "unseen").children(last)
          ),
        failure &&
          h.p.attr("role", "alert").class("email-error").children(t(failure))
      );
    },
    subscriptions: () => [clock((now) => Message.Ticked({ now }))],
  })
  .pipe(
    Component.provide(Layer.mergeAll(SetEmailSaving.layer, CopyText.layer))
  );
