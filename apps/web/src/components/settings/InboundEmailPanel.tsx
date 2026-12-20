import type { V1Result } from "@teak/api/operations";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Switch } from "effect/ui/kit/Switch";
import { useRef, useState } from "react";
import { Copy, LoaderCircle, Mail } from "vadivam";
import { useHydratedNow } from "../../hooks/useHydratedNow";
import { isRateLimitError } from "../../lib/cardErrors";
import { copyText } from "../../lib/clipboard";
import { fire } from "../../lib/scoped";
import { buttonVariants } from "../ui/buttonVariants";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import { formatRelativeTime } from "./importExportFormat";

export type InboundEmailState = V1Result<"getEmailSaving">;

export interface InboundEmailPanelProps {
  onDisable: () => Effect.Effect<unknown, unknown>;
  onEnable: () => Effect.Effect<unknown, unknown>;
  state: InboundEmailState | null | undefined;
}

const Message = Schema.Union([
  Schema.TaggedStruct("Toggle", { checked: Schema.Boolean }),
  Schema.TaggedStruct("Copy", {}),
]);
const Saving = Html.component({
  name: "EmailSaving",
  props: Schema.Struct({
    title: Schema.String,
    intro: Schema.String,
    loading: Schema.NullOr(Schema.String),
    address: Schema.NullOr(Schema.String),
    sender: Schema.String,
    senderText: Schema.String,
    last: Schema.NullOr(Schema.String),
    busy: Schema.NullOr(Schema.String),
    disabled: Schema.Boolean,
    copy: Schema.String,
    copyLabel: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const {
      title,
      intro,
      loading,
      address,
      sender,
      senderText,
      last,
      busy,
      disabled,
      copy,
      copyLabel,
      error,
    } = h.props;
    const checked = address !== null;
    const [before, after] = senderText.split("{sender}");
    const senderLine = h.span.children(
      before,
      h.span.class("font-medium").children(sender),
      after
    );
    const at = address?.lastIndexOf("@") ?? -1;
    const middle = at > 0 ? at : Math.ceil((address?.length ?? 0) / 2);
    const control = loading
      ? h.span
          .attrs({ "aria-busy": "true", role: "status" })
          .class("bg-muted block h-[22px] w-[38px] animate-pulse rounded-full")
          .children(h.span.class("sr-only").children(loading))
      : Switch(h, {
          props: { checked, disabled },
          onToggle: (next) => ({
            _tag: "Toggle" as const,
            checked: next.checked,
          }),
          view: (parts) =>
            parts
              .root(
                h.button
                  .attr("aria-label", title)
                  .class(
                    "focus-visible:ring-ring inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full p-0.5 transition-colors outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
                    checked ? "bg-primary" : "bg-input dark:bg-muted"
                  )
              )
              .children(
                parts.thumb(
                  h.span.class(
                    "size-[18px] rounded-full bg-white shadow-sm transition-transform",
                    checked && "translate-x-4"
                  )
                )
              ),
        });
    const row = h.div
      .attr("data-slot", "settings-row")
      .class(
        "fallback:min-h-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
      )
      .children(
        h.div
          .class("flex min-w-0 flex-1 basis-24 items-center gap-3")
          .children(
            h.span
              .class(
                "flex size-7 shrink-0 items-center justify-center rounded-lg bg-blue-500 text-white"
              )
              .children(Icon(h, Mail, { class: "size-4" })),
            h.div
              .class("min-w-0 flex-1")
              .children(
                h.h3
                  .attr("id", "save-by-email-title")
                  .class("text-sm leading-5 font-normal")
                  .children(title),
                h.div
                  .class("text-muted-foreground text-[13px] leading-5")
                  .children(!checked && senderText ? senderLine : intro)
              )
          ),
        h.div
          .class("flex max-w-full shrink-0 flex-wrap items-center gap-2")
          .children(
            busy &&
              h.span
                .attrs({ role: "status", "aria-label": busy })
                .children(
                  Icon(h, LoaderCircle, { class: "size-4 animate-spin" })
                ),
            control
          )
      );
    const addressRow =
      address &&
      h.div.class("flex min-w-0 items-center gap-2 px-4 py-3").children(
        h.span
          .attrs({ "data-slot": "inbound-address", title: address })
          .class(
            "bg-muted flex h-8 min-w-0 flex-1 items-center rounded-md px-3 font-mono text-[13px]"
          )
          .children(
            h.span.class("min-w-0 truncate").children(address.slice(0, middle)),
            h.span.class("shrink-0").children(address.slice(middle))
          ),
        h.button
          .attrs({
            "aria-label": copyLabel,
            type: "button",
            "data-slot": "button",
          })
          .class(buttonVariants({ size: "sm", variant: "outline" }))
          .on("click", { _tag: "Copy" })
          .children(Icon(h, Copy), copy)
      );
    return h.section
      .attrs({
        id: "save-by-email",
        "data-slot": "settings-section",
        "aria-labelledby": "save-by-email-title",
      })
      .class("scroll-mt-20")
      .children(
        h.div
          .attr("data-slot", "settings-group")
          .class("bg-card divide-y overflow-hidden rounded-xl border")
          .children(
            row,
            addressRow,
            checked &&
              h.p
                .class(
                  "text-muted-foreground flex flex-wrap gap-x-2 px-4 py-2.5 text-[13px] leading-5"
                )
                .children(senderLine, last && h.span.children(last)),
            error &&
              h.p
                .attr("role", "alert")
                .class("text-destructive px-4 py-2.5 text-xs leading-5")
                .children(error)
          )
      );
  },
});

export function InboundEmailSection({
  onDisable,
  onEnable,
  state,
}: InboundEmailPanelProps) {
  const t = useTranslations("settings.inboundEmail");
  const tc = useTranslations("common");
  const tFormat = useTranslations("settings.format");
  const tIntegrations = useTranslations("settings.integrations");
  const locale = useIntlLocale();
  const now = useHydratedNow();
  const [busy, setBusy] = useState<"enable" | "disable" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<boolean>(false);

  const run = (
    action: "enable" | "disable",
    change: () => Effect.Effect<unknown, unknown>
  ) => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    setBusy(action);
    setError(null);
    fire(
      change().pipe(
        Effect.catch((caught) =>
          Effect.sync(() =>
            setError(
              t(isRateLimitError(caught) ? "rateLimited" : "genericError")
            )
          )
        ),
        Effect.ensuring(
          Effect.sync(() => {
            inFlight.current = false;
            setBusy(null);
          })
        )
      )
    );
  };

  const copy = (address: string) =>
    fire(
      copyText(address, {
        copied: t("addressCopied"),
        failed: t("copyFailed"),
      })
    );

  let senderKey: "sendFrom" | "unverified" | "verifyToTurnOn" | null = null;
  if (state?.enabled) {
    senderKey = state.senderVerified ? "sendFrom" : "unverified";
  } else if (state && !state.senderVerified) {
    senderKey = "verifyToTurnOn";
  }
  // Split the translated sentence around a known placeholder. Render the
  // actual address as a text node, independently of the localized markup.
  const senderText = senderKey
    ? t.markup(senderKey, { sender: "{sender}", strong: (text) => text })
    : "";
  const last =
    state?.enabled && state.lastReceivedAt !== null && now !== null
      ? t("lastReceived", {
          when: formatRelativeTime(state.lastReceivedAt, now, tFormat, locale),
        })
      : null;
  return (
    <EffectView
      component={Saving}
      onEmit={(event) => {
        if (event._tag === "Copy") {
          if (state?.enabled) {
            copy(state.address);
          }
        } else if (event.checked) {
          run("enable", onEnable);
        } else {
          run("disable", onDisable);
        }
      }}
      props={{
        title: tIntegrations("saveByEmailTitle"),
        intro: t("intro"),
        loading: state === undefined ? t("loading") : null,
        senderText,
        sender: state?.sender ?? "",
        last,
        address: state?.enabled ? state.address : null,
        disabled:
          !(state && (state.enabled || state.senderVerified)) || busy !== null,
        busy:
          busy === null ? null : t(busy === "enable" ? "turnOn" : "turnOff"),
        copy: tc("copy"),
        copyLabel: t("copyAddress"),
        error,
      }}
    />
  );
}
