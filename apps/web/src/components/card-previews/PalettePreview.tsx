import { useTranslations } from "@teak/i18n/react";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { ContextMenu } from "effect/ui/kit/ContextMenu";
import * as UiSchema from "effect/ui/UiSchema";
import { useId, useState } from "react";
import { X } from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { ClientCard } from "@/lib/cardTypes";
import { fire, listen, useScopedLayout } from "@/lib/scoped";
import { copyColorHexToClipboard } from "../../lib/clipboard";
import { AddColorPopover } from "./AddColorPopover";

interface PalettePreviewProps {
  card: ClientCard;
  isFull?: boolean;
  onAddColor?: (hex: string) => Effect.Effect<boolean>;
  onRemoveColor?: (hex: string) => void;
}

const Action = UiSchema.TaggedEnum({
  Copy: { hex: Schema.String },
  Remove: { hex: Schema.String },
  Menu: { id: Schema.NullOr(Schema.String) },
});
const Color = Schema.Struct({
  hex: Schema.String,
  id: Schema.String,
  copy: Schema.String,
  remove: Schema.String,
});
type H = Html.H<typeof Action.Type>;

function buttons(
  h: H,
  { hex, copy, remove }: typeof Color.Type,
  canRemove: boolean
) {
  return [
    h.button
      .attrs({ "aria-label": copy, title: copy, type: "button" })
      .class(
        "focus-visible:ring-ring/50 flex size-full cursor-pointer items-end justify-center p-4 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      )
      .style({ backgroundColor: hex })
      .on("click", Action.Copy({ hex }))
      .children(
        h.span
          .class(
            "bg-background/90 text-foreground group-hover:bg-background inline-flex h-8 items-center rounded-full px-3 text-sm font-medium tabular-nums shadow-xs transition-colors"
          )
          .children(hex)
      ),
    canRemove &&
      h.button
        .attrs({ "aria-label": remove, title: remove, type: "button" })
        .class(
          "bg-background/90 text-foreground hover:bg-background focus-visible:ring-ring/50 absolute top-2 right-2 flex size-7 cursor-pointer items-center justify-center rounded-full opacity-0 shadow-xs transition-opacity outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-[3px] [@media(hover:none)]:opacity-100"
        )
        .on("click", Action.Remove({ hex }))
        .children(Icon(h, X, { class: "size-3.5" })),
  ];
}
const Swatches = Html.component({
  name: "PaletteSwatches",
  model: Schema.Null,
  props: Schema.Struct({
    empty: Schema.String,
    colors: Schema.Array(Color),
    canRemove: Schema.Boolean,
    removeColor: Schema.String,
    active: Schema.NullOr(Schema.String),
  }),
  message: Action,
  events: Action,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const p = h.props;
    if (!p.colors.length) {
      return h.p
        .class("text-muted-foreground flex h-32 items-center")
        .children(p.empty);
    }
    const active = p.colors.find((c) => c.id === p.active);
    return ContextMenu(h, {
      props: {
        open: Boolean(active && p.canRemove),
        disabled: !p.canRemove,
        items: [{ value: "remove", label: p.removeColor }],
      },
      onEmit: {
        RequestedOpen: ({ triggerId }) => Action.Menu({ id: triggerId }),
        RequestedClose: () => Action.Menu({ id: null }),
        Picked: () => (active ? Action.Remove({ hex: active.hex }) : undefined),
        Highlighted: () => undefined,
        Settled: () => undefined,
      },
      view: (m) => {
        const colors = p.colors.map((c) => {
          const swatch = h.div
            .key(c.id)
            .attr("id", c.id)
            .class(
              "group relative flex h-32 min-w-24 flex-1 basis-0 md:h-56 md:min-w-28"
            );
          return (
            p.canRemove ? m.trigger(swatch.attr("tabindex", "-1")) : swatch
          ).children(buttons(h, c, p.canRemove));
        });
        const popup = m
          .popup(
            h.div.class(
              "bg-popover text-popover-foreground min-w-32 rounded-xl border p-1 shadow-md outline-none"
            )
          )
          .children(
            m
              .item({
                value: "remove",
                element: h.div.class(
                  "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                ),
              })
              .children(p.removeColor)
          );
        return h.div
          .class(
            "flex w-full max-w-3xl flex-wrap overflow-hidden rounded-2xl border"
          )
          .children(
            colors,
            m
              .backdrop(
                h.div.class(
                  "fixed inset-0 m-0 size-full border-0 bg-transparent p-0"
                )
              )
              ?.children(),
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

export function PalettePreview({
  card,
  isFull = false,
  onAddColor,
  onRemoveColor,
}: PalettePreviewProps) {
  const t = useTranslations("cardPreviews.palette");
  const tClipboard = useTranslations("lib.clipboard");
  const colors = card.colors || [];
  const id = useId();
  const [active, setActive] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const adding = draft !== null && Boolean(onAddColor);
  // The enclosing card dialog would otherwise handle Escape before the kit.
  useScopedLayout(() => {
    if (!(active || adding)) {
      return Effect.void;
    }
    return listen(
      window,
      "keydown",
      (event: KeyboardEvent) => {
        if (
          event.key !== "Escape" ||
          event.isComposing ||
          event.defaultPrevented
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        setActive(null);
        setDraft(null);
      },
      { capture: true }
    );
  }, [active, adding]);
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4">
      <EffectView
        component={Swatches}
        onEmit={(event) => {
          switch (event._tag) {
            case "Copy":
              fire(copyColorHexToClipboard(event.hex, tClipboard));
              break;
            case "Remove":
              setActive(null);
              onRemoveColor?.(event.hex);
              break;
            case "Menu":
              setActive(event.id);
              break;
            default:
              break;
          }
        }}
        props={{
          colors: colors.map(({ hex }) => ({
            hex,
            id: `${id}-${hex.slice(1)}`,
            copy: t("copy", { hex }),
            remove: t("remove", { hex }),
          })),
          canRemove: Boolean(onRemoveColor),
          active,
          empty: t("empty"),
          removeColor: t("removeColor"),
        }}
      />
      {onAddColor ? (
        <AddColorPopover
          colors={colors}
          draft={draft}
          isFull={isFull}
          onAddColor={onAddColor}
          setDraft={setDraft}
        />
      ) : null}
    </div>
  );
}
