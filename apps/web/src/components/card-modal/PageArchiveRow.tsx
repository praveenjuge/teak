import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import {
  type PageArchiveFailureReason,
  toPageArchiveFailureReason,
} from "@teak/shared/pageArchive";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Tooltip, TooltipEvents } from "effect/ui/kit/Tooltip";
import { Info } from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { type ClientCard, processingStage } from "@/lib/cardTypes";
import { US_ENGLISH_LOCALE } from "@/lib/englishTranslators";

export type PageArchiveRowState =
  | { bytes: number; kind: "saved"; textOnly: boolean }
  | { kind: "saving" }
  | { kind: "failed"; reason: PageArchiveFailureReason };

const SAVING = new Set(["pending", "in_progress"]);

export const pageArchiveRowState = (
  card: Pick<ClientCard, "archive" | "processingStatus" | "type">
): PageArchiveRowState | null => {
  if (card.type !== "link") {
    return null;
  }
  if (card.archive) {
    return {
      bytes: card.archive.bytes,
      kind: "saved",
      textOnly: card.archive.kind === "text_only",
    };
  }
  const stage = processingStage(card, "archive");
  if (stage?.status === "failed") {
    return {
      kind: "failed",
      reason: toPageArchiveFailureReason(
        typeof stage.error === "string" ? stage.error : undefined
      ),
    };
  }
  return stage?.status && SAVING.has(stage.status) ? { kind: "saving" } : null;
};

const FAILURE_MESSAGES = {
  archive_error: "archiveFailedUnreachable",
  blocked_url: "archiveFailedBlocked",
  http_error: "archiveFailedSiteError",
  not_html: "archiveFailedNotPage",
  page_gone: "archiveFailedGone",
  site_refused: "archiveFailedRefused",
  too_large: "archiveFailedTooLarge",
  unreachable: "archiveFailedUnreachable",
} as const satisfies Record<PageArchiveFailureReason, string>;

const ArchiveRow = Html.component({
  name: "PageArchiveRow",
  props: Schema.Struct({
    label: Schema.String,
    value: Schema.String,
    saving: Schema.Boolean,
    reason: Schema.NullOr(Schema.String),
  }),
  model: Schema.Boolean,
  message: TooltipEvents,
}).make({
  init: () => false,
  update: (_, event) => event._tag === "RequestedOpen",
  view: (h, open) => {
    const { label, value, saving, reason } = h.props;
    const content = () => {
      if (saving) {
        return h.span
          .class("text-muted-foreground inline-flex items-center gap-2")
          .children(
            h.span
              .attrs({ "aria-hidden": "true", "data-slot": "skeleton" })
              .class("bg-accent fallback:rounded-md h-3 w-12 animate-pulse"),
            value
          );
      }
      if (!reason) {
        return value;
      }
      return Tooltip(h, {
        props: { open, delay: 300, side: "left", sideOffset: 0 },
        onEmit: (event) => event,
        view: (tip) => {
          const trigger = tip
            .trigger(
              h.button
                .attrs({
                  "aria-label": reason,
                  type: "button",
                  "data-slot": "tooltip-trigger",
                })
                .class(
                  "text-muted-foreground hover:text-foreground focus-visible:ring-ring flex size-5 shrink-0 items-center justify-center rounded-sm focus-visible:ring-2 focus-visible:outline-none [&_svg]:size-3.5"
                )
            )
            .children(Icon(h, Info));
          const popup = tip
            .popup(
              h.div
                .attr("data-slot", open ? "tooltip-content" : undefined)
                .class(
                  "bg-foreground text-background w-fit max-w-64 rounded-md px-3 py-1.5 text-left text-xs text-balance whitespace-normal"
                )
            )
            .children(
              reason,
              tip.arrow(
                h.div.class(
                  "bg-foreground size-2.5 rotate-45 rounded-[2px] data-[side=bottom]:-top-1 data-[side=left]:-right-1 data-[side=right]:-left-1 data-[side=top]:-bottom-1"
                )
              )
            );
          return h.div
            .class("text-muted-foreground inline-flex items-center gap-1")
            .children(
              h.span.children(value),
              trigger,
              tip
                .positioner(
                  h.div.class("overflow-visible border-0 bg-transparent p-0")
                )
                .children(popup)
            );
        },
      });
    };
    return h.div
      .class("flex min-h-7 items-center justify-between gap-4")
      .children(
        h.dt.class("text-muted-foreground shrink-0").children(label),
        h.dd
          .class("min-w-0 truncate text-right whitespace-nowrap")
          .children(content())
      );
  },
});

export function PageArchiveRow({ card }: { card: ClientCard }) {
  const t = useTranslations("cardModal.details");
  const locale = useIntlLocale(US_ENGLISH_LOCALE);
  const state = pageArchiveRowState(card);
  if (!state) {
    return null;
  }
  let value: string;
  if (state.kind === "saved") {
    value = state.textOnly
      ? t("archiveTextOnly")
      : formatBytes(state.bytes, locale);
  } else {
    value = state.kind === "saving" ? t("archiveSaving") : t("archiveFailed");
  }
  return (
    <EffectView
      component={ArchiveRow}
      key={state.kind}
      props={{
        label: t("archive"),
        value,
        saving: state.kind === "saving",
        reason:
          state.kind === "failed" ? t(FAILURE_MESSAGES[state.reason]) : null,
      }}
    />
  );
}
