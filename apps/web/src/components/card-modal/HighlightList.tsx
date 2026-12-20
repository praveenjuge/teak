import { useTranslations } from "@teak/i18n/react";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { useId, useState } from "react";
import { Ellipsis, Trash } from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { isAnchored } from "@/hooks/cardHighlights";
import type { ClientCard } from "@/lib/cardTypes";
import { listen, useScopedLayout } from "@/lib/scoped";
import type { CardHighlightsPanelControl } from "./CardMetadataPanel";

const Action = UiSchema.TaggedEnum({
  Jump: { id: Schema.String },
  Toggle: { trigger: Schema.NullOr(Schema.String) },
  Remove: { id: Schema.String },
});
const Row = Schema.Struct({
  id: Schema.String,
  trigger: Schema.String,
  quote: Schema.String,
  note: Schema.NullOr(Schema.String),
  anchored: Schema.Boolean,
});
function passage(
  h: Html.H<typeof Action.Type>,
  row: typeof Row.Type,
  canJump: boolean,
  missing: string
) {
  const text = [
    h.span
      .class(
        "line-clamp-3 border-l-2 border-[var(--highlight-active)] pl-3 text-sm leading-relaxed"
      )
      .attr("dir", "auto")
      .children(row.quote),
    row.note &&
      h.span
        .class(
          "text-muted-foreground mt-1 line-clamp-3 pl-3.5 text-[13px] whitespace-pre-line"
        )
        .attr("dir", "auto")
        .children(row.note),
  ];
  return row.anchored
    ? h.button
        .attr("type", "button")
        .class(
          "hover:bg-foreground/5 focus-visible:ring-ring flex w-full min-w-0 flex-col rounded-md py-1.5 pr-7 pl-1 text-left transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none"
        )
        .disabled(!canJump)
        .on("click", Action.Jump({ id: row.id }))
        .children(...text)
    : h.div
        .class("flex min-w-0 flex-col py-1.5 pr-7 pl-1")
        .children(
          ...text,
          h.span
            .class("text-muted-foreground mt-1 pl-3.5 text-xs")
            .children(missing)
        );
}

const List = Html.component({
  name: "CardHighlights",
  props: Schema.Struct({
    rows: Schema.Array(Row),
    canJump: Schema.Boolean,
    canRemove: Schema.Boolean,
    actions: Schema.String,
    remove: Schema.String,
    missing: Schema.String,
    active: Schema.NullOr(Schema.String),
  }),
  model: Schema.Null,
  message: Action,
  events: Action,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const p = h.props;
    const active = p.rows.find((row) => row.trigger === p.active);
    return Menu(h, {
      props: {
        open: Boolean(active),
        triggerId: p.active,
        align: "end",
        sideOffset: 4,
        modal: false,
        items: [{ value: "remove", label: p.remove }],
      },
      onEmit: {
        RequestedOpen: ({ triggerId }) => Action.Toggle({ trigger: triggerId }),
        RequestedClose: () => Action.Toggle({ trigger: null }),
        Picked: () => (active ? Action.Remove({ id: active.id }) : undefined),
        Settled: () => undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) => {
        const list = h.ul.class("-mx-1 space-y-1").children(
          ...p.rows.map((row) =>
            h.li
              .key(row.id)
              .class("group/highlight relative")
              .children(
                passage(h, row, p.canJump, p.missing),
                p.canRemove &&
                  m
                    .trigger({
                      element: h.button
                        .attrs({
                          id: row.trigger,
                          "aria-label": p.actions,
                          type: "button",
                        })
                        .class(
                          "text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-ring absolute top-1 right-0 flex size-6 items-center justify-center rounded-md opacity-0 transition-opacity duration-150 group-focus-within/highlight:opacity-100 group-hover/highlight:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:outline-none data-popup-open:opacity-100 pointer-coarse:opacity-100 [&_svg]:size-3.5"
                        ),
                    })
                    .children(Icon(h, Ellipsis))
              )
          )
        );
        if (!p.canRemove) {
          return list;
        }
        const remove = m
          .item({
            value: "remove",
            element: h.div.class(
              "relative flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-hidden data-highlighted:bg-accent data-highlighted:text-accent-foreground"
            ),
          })
          .children(
            Icon(h, Trash, { class: "text-muted-foreground size-4 shrink-0" }),
            p.remove
          );
        const popup = m
          .popup(
            h.div.class(
              "bg-popover text-popover-foreground min-w-32 rounded-xl border p-1 shadow-md outline-none"
            )
          )
          .children(remove);
        return h.div
          .class("contents")
          .children(
            list,
            m
              .positioner(
                h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
              )
              .children(popup)
          );
      },
    });
  },
});

export function HighlightList({
  card,
  control,
}: {
  card: ClientCard;
  control: CardHighlightsPanelControl;
}) {
  const t = useTranslations("cardModal.panel");
  const tc = useTranslations("common");
  const id = useId();
  const [trigger, setTrigger] = useState<string | null>(null);
  const rows = control.items.map((item) => ({
    id: item.id,
    trigger: `${id}-${item.id}`,
    quote: item.quote,
    note: item.note ?? null,
    anchored: isAnchored(item),
  }));
  const active =
    !card.isDeleted && rows.some((row) => row.trigger === trigger)
      ? trigger
      : null;
  // The enclosing dialog otherwise handles Escape before the menu.
  useScopedLayout(() => {
    if (!active) {
      return Effect.void;
    }
    return listen(
      window,
      "keydown",
      (event: KeyboardEvent) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.isComposing
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        setTrigger(null);
        document.getElementById(active)?.focus();
      },
      { capture: true }
    );
  }, [active]);
  return (
    <EffectView
      component={List}
      onEmit={(event) => {
        switch (event._tag) {
          case "Toggle":
            setTrigger(event.trigger);
            break;
          case "Jump":
            control.onJump?.(event.id);
            break;
          case "Remove": {
            setTrigger(null);
            const item = control.items.find((row) => row.id === event.id);
            if (item && !card.isDeleted) {
              control.onRemove(item);
            }
            break;
          }
          default:
            break;
        }
      }}
      props={{
        active,
        rows,
        canJump: Boolean(control.onJump),
        canRemove: !card.isDeleted,
        actions: t("highlightActions"),
        remove: tc("remove"),
        missing: card.article ? t("highlightNotFound") : t("highlightWaiting"),
      }}
    />
  );
}
