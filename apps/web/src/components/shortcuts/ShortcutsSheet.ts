import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { X } from "vadivam";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
import { kbd } from "@/components/ui/parts";
import { onApple } from "@/lib/applePlatform";
import { I18n } from "@/lib/i18n";
import {
  keyboardShortcutGroups,
  platformKey,
  SHORTCUTS_DIALOG_ATTRIBUTE,
} from "@/lib/keyboardShortcuts";
import {
  closeShortcuts,
  finishShortcuts,
  Overlays,
  shortcutsListCommands,
} from "@/lib/shortcutsList";
import { shortcutAccessibleLabel } from "./shortcutAccessibleLabel";

const Message = UiSchema.TaggedEnum({ OnApple: {}, Closed: {}, Settled: {} });

interface Row {
  readonly accessible: string;
  readonly keys: readonly string[];
  readonly label: string;
  readonly sequence: boolean;
  readonly syntax: boolean;
}
interface Group {
  readonly rows: readonly Row[];
  readonly title: string;
}
type H = Html.H<typeof Message.Type>;

function shortcut(h: H, row: Row, then: string) {
  const keys = row.keys.flatMap((key, i) => {
    const cap = kbd(
      h,
      key,
      row.syntax ? "font-mono tracking-normal" : undefined
    );
    return row.sequence && i > 0
      ? [
          h.span
            .attr("aria-hidden", "true")
            .class("text-muted-foreground text-xs")
            .children(then),
          cap,
        ]
      : [cap];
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

function section(h: H, group: Group, i: number, then: string) {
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

/** The list of keyboard shortcuts. */
export const ShortcutsSheet = Html.component({
  name: "KeyboardShortcuts",
  model: Schema.Struct({ apple: Schema.Boolean }),
  message: Message,
  reads: { i18n: I18n, overlays: Overlays },
})
  .make({
    init: () => ({ apple: false }),
    subscriptions: () => [onApple(Message.OnApple())],
    update: {
      OnApple: ($) => $.evolve({ apple: true }),
      Closed: ($) => $.run(closeShortcuts()),
      Settled: ($) => $.run(finishShortcuts()),
    },
    view: (h, { apple }) => {
      const { i18n, overlays } = h.reads;
      const t = i18n.t("modals.shortcuts");
      const groups: readonly Group[] = keyboardShortcutGroups(
        i18n.t("shortcuts")
      ).map(({ rows, title }) => ({
        title,
        rows: rows.map((row) => {
          const keys = row.keys.map((key) => platformKey(key, apple));
          return {
            accessible: shortcutAccessibleLabel({ ...row, keys }, t),
            keys,
            label: row.label,
            sequence: !!row.sequence,
            syntax: !!row.syntax,
          };
        }),
      }));
      return Dialog(h, {
        props: { finalFocus: false, open: overlays.open === "shortcuts" },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => Message.Closed(),
          Settled: (settled) => (settled.open ? undefined : Message.Settled()),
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
                .children(t("title")),
              d
                .description(h.p.class("text-muted-foreground text-xs"))
                .children(t("description"))
            );
          const rows = h.div
            .class("min-h-0 overflow-y-auto px-5 pb-3")
            .children(
              groups.map((group, i) => section(h, group, i, t("then")))
            );
          const close = d
            .close(
              h.button
                .attrs({
                  "aria-label": i18n.t("ui")("close"),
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
      });
    },
  })
  .pipe(Component.provide(shortcutsListCommands));
