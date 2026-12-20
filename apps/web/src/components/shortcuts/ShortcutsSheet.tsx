import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import { useMemo } from "react";
import { X } from "vadivam";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { useIsApplePlatform } from "@/hooks/useIsApplePlatform";
import {
  keyboardShortcutGroups,
  platformKey,
  SHORTCUTS_DIALOG_ATTRIBUTE,
} from "@/lib/keyboardShortcuts";
import { shortcutAccessibleLabel } from "./shortcutAccessibleLabel";

const Row = Schema.Struct({
  label: Schema.String,
  accessible: Schema.String,
  keys: Schema.Array(Schema.String),
  syntax: Schema.Boolean,
  sequence: Schema.Boolean,
});
const Group = Schema.Struct({ title: Schema.String, rows: Schema.Array(Row) });
const Action = Schema.Union([
  Schema.TaggedStruct("Close", {}),
  Schema.TaggedStruct("Closed", {}),
]);
type H = Html.H<typeof Action.Type>;

function shortcut(h: H, row: typeof Row.Type, then: string) {
  const keys = row.keys.flatMap((key, i) => {
    const kbd = h.kbd
      .attrs({ "aria-hidden": "true", "data-slot": "kbd" })
      .class(
        "bg-muted text-muted-foreground pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm border px-1 text-[11px] leading-none font-medium select-none",
        row.syntax ? "font-mono tracking-normal" : "font-sans"
      )
      .children(key);
    return row.sequence && i > 0
      ? [
          h.span
            .attr("aria-hidden", "true")
            .class("text-muted-foreground text-xs")
            .children(then),
          kbd,
        ]
      : [kbd];
  });
  return h.div
    .class("flex h-7 items-center justify-between gap-3")
    .children(
      h.dt.class("min-w-0 truncate text-[13px]").children(row.label),
      h.dd
        .class("shrink-0")
        .children(
          h.span
            .attr("data-slot", "kbd-group")
            .class("inline-flex items-center gap-1")
            .children(h.span.class("sr-only").children(row.accessible), keys)
        )
    );
}

function section(h: H, group: typeof Group.Type, i: number, then: string) {
  const id = `shortcut-group-${i}`;
  return h.section
    .attr("aria-labelledby", id)
    .children(
      h.h3
        .class(
          "bg-background text-muted-foreground sticky top-0 z-10 pt-3 pb-1 text-xs font-medium"
        )
        .attr("id", id)
        .children(group.title),
      h.dl.children(group.rows.map((row) => shortcut(h, row, then)))
    );
}

const Sheet = Html.component({
  name: "KeyboardShortcuts",
  model: Schema.Struct({}),
  message: Action,
  events: Action,
  props: Schema.Struct({
    open: Schema.Boolean,
    title: Schema.String,
    description: Schema.String,
    sequenceLabel: Schema.String,
    close: Schema.String,
    groups: Schema.Array(Group),
  }),
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) =>
    Dialog(h, {
      props: { open: h.props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => ({ _tag: "Close" }) as const,
        Settled: ({ open }) =>
          open ? undefined : ({ _tag: "Closed" } as const),
      },
      view: (d) => {
        const portal = d.portal(h.div);
        if (!portal) {
          return h.div.class("contents").children();
        }
        const backdrop = d
          .backdrop(
            h.div
              .attr("data-slot", "dialog-overlay")
              .class(dialogBackdrop, "bg-black/50 dark:bg-black/80")
          )
          ?.children();
        const header = h.div
          .class("flex flex-col gap-1 border-b px-5 pt-5 pb-3 text-left")
          .children(
            d
              .title(h.h2.class("pr-8 text-base font-semibold"))
              .children(h.props.title),
            d
              .description(h.p.class("text-muted-foreground text-xs"))
              .children(h.props.description)
          );
        const rows = h.div
          .class("min-h-0 overflow-y-auto px-5 pb-3")
          .children(
            h.props.groups.map((group, i) =>
              section(h, group, i, h.props.sequenceLabel)
            )
          );
        const close = d
          .close(
            h.button
              .attrs({
                "aria-label": h.props.close,
                "data-slot": "dialog-close",
              })
              .class(
                "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring absolute top-3 right-3 flex size-7 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
              )
          )
          .children(Icon(h, X, { class: "size-4" }));
        const popup = d
          .popup(
            h.div
              .attrs({
                [SHORTCUTS_DIALOG_ATTRIBUTE]: "",
                "data-slot": "dialog-content",
              })
              .class(
                dialogPopup,
                "flex max-h-[calc(100dvh-4rem)] flex-col overflow-hidden sm:max-w-sm"
              )
          )
          .children(header, rows, close);
        return h.div
          .class("contents")
          .children(
            portal.children(
              backdrop,
              d.viewport(h.div.class(dialogViewport)).children(popup)
            )
          );
      },
    }),
});

interface Props {
  finalFocus?: () => HTMLElement | boolean;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}

export function ShortcutsSheet({ open, finalFocus, onOpenChange }: Props) {
  const t = useTranslations("modals.shortcuts");
  const ui = useTranslations("ui");
  const tShortcuts = useTranslations("shortcuts");
  const apple = useIsApplePlatform();
  const groups = useMemo(
    () =>
      keyboardShortcutGroups(tShortcuts).map((group) => ({
        title: group.title,
        rows: group.rows.map((row) => {
          const keys = row.keys.map((key) => platformKey(key, apple));
          return {
            label: row.label,
            keys,
            syntax: !!row.syntax,
            sequence: !!row.sequence,
            accessible: shortcutAccessibleLabel({ ...row, keys }, t),
          };
        }),
      })),
    [tShortcuts, t, apple]
  );
  return (
    <EffectView
      component={Sheet}
      onEmit={(event) => {
        if (event._tag === "Close") {
          onOpenChange(false);
          return;
        }
        const target = finalFocus?.();
        if (target instanceof HTMLElement) {
          target.focus({ preventScroll: true });
        }
      }}
      props={{
        open,
        title: t("title"),
        description: t("description"),
        sequenceLabel: t("then"),
        close: ui("close"),
        groups,
      }}
    />
  );
}
