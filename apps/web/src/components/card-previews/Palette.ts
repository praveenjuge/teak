import {
  MAX_PALETTE_COLORS,
  parsePaletteHex,
} from "@teak/shared/utils/colorUtils";
import { Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { ContextMenu } from "effect/ui/kit/ContextMenu";
import { Popover } from "effect/ui/kit/Popover";
import * as UiSchema from "effect/ui/UiSchema";
import { Plus, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import type { ClientCard } from "@/lib/cardTypes";
import { CopyText } from "@/lib/clipboardCommand";
import { I18n } from "@/lib/i18n";
import { paletteEditing, paletteHasColor } from "@/lib/paletteColors";
import { AddColor, RemoveColor } from "./paletteCommands";

const DEFAULT_PICKER_HEX = "#FF5500";

const PaletteCard = Schema.declare(
  (value: unknown): value is ClientCard =>
    typeof value === "object" && value !== null && "id" in value
);

const Message = UiSchema.TaggedEnum({
  Added: { ok: Schema.Boolean },
  OpenedMenu: { id: Schema.NullOr(Schema.String) },
  PressedCopy: { hex: Schema.String },
  PressedRemove: { hex: Schema.String },
  Submitted: {},
  Toggled: { open: Schema.Boolean },
  Typed: { value: Schema.String },
});
type H = Html.H<typeof Message.Type>;

const Model = Schema.Struct({
  /** What is typed for a new color, or null while its form is closed. */
  draft: Schema.NullOr(Schema.String),
  /** The swatch whose menu is open. */
  menu: Schema.NullOr(Schema.String),
  saving: Schema.Boolean,
});

interface Swatch {
  copy: string;
  hex: string;
  id: string;
  remove: string;
}

function buttons(h: H, { hex, copy, remove }: Swatch, canRemove: boolean) {
  return [
    h.button
      .attrs({ "aria-label": copy, title: copy, type: "button" })
      .class(
        "focus-visible:ring-ring/50 flex size-full cursor-pointer items-end justify-center p-4 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      )
      .style({ backgroundColor: hex })
      .on("click", Message.PressedCopy({ hex }))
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
        .on("click", Message.PressedRemove({ hex }))
        .children(Icon(h, X, { class: "size-3.5" })),
  ];
}

const swatchRow = (
  h: H,
  {
    canRemove,
    menu,
    removeLabel,
    swatches,
  }: {
    canRemove: boolean;
    menu: string | null;
    removeLabel: string;
    swatches: Swatch[];
  }
) => {
  const active = swatches.find(({ id }) => id === menu);
  return ContextMenu(h, {
    props: {
      open: Boolean(active && canRemove),
      disabled: !canRemove,
      items: [{ value: "remove", label: removeLabel }],
    },
    onEmit: {
      RequestedOpen: ({ triggerId }) => Message.OpenedMenu({ id: triggerId }),
      RequestedClose: () => Message.OpenedMenu({ id: null }),
      Picked: () =>
        active ? Message.PressedRemove({ hex: active.hex }) : undefined,
      Highlighted: () => undefined,
      Settled: () => undefined,
    },
    view: (m) => {
      const colors = swatches.map((c) => {
        const swatch = h.div
          .key(c.id)
          .attr("id", c.id)
          .class(
            "group relative flex h-32 min-w-24 flex-1 basis-0 md:h-56 md:min-w-28"
          );
        return (
          canRemove ? m.trigger(swatch.attr("tabindex", "-1")) : swatch
        ).children(buttons(h, c, canRemove));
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
            .children(removeLabel)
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
};

interface Form {
  canAdd: boolean;
  color: string;
  label: string;
  open: boolean;
  pick: string;
  problem: string | null;
  problemId: string;
  saving: boolean;
  submit: string;
  text: string;
  trigger: string;
}

function picker(h: H, p: Form) {
  return h.label
    .class(
      "relative size-9 flex-none cursor-pointer overflow-hidden rounded-md border"
    )
    .style({ backgroundColor: p.color })
    .children(
      h.span.class("sr-only").children(p.pick),
      h.input
        .attr("type", "color")
        .class("absolute inset-0 size-full cursor-pointer opacity-0")
        .disabled(p.saving)
        .value(p.color.toLowerCase())
        .on("input", ({ value }) =>
          Message.Typed({ value: value.toUpperCase() })
        )
    );
}

function field(h: H, p: Form) {
  return h.input
    .attrs({
      "aria-describedby": p.problem ? p.problemId : undefined,
      "aria-invalid": p.problem ? "true" : undefined,
      "aria-label": p.label,
      "data-slot": "input",
      autocomplete: "off",
      placeholder: DEFAULT_PICKER_HEX,
      readonly: p.saving ? "" : undefined,
      spellcheck: "false",
    })
    .class(
      "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 h-9 min-w-0 rounded-full border bg-transparent px-3 text-base md:text-sm flex w-full py-1 transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 font-mono"
    )
    .value(p.text)
    .on("input", ({ value }) => Message.Typed({ value }));
}

const addColor = (h: H, p: Form) =>
  Popover(h, {
    props: { open: p.open, side: "bottom", align: "center", sideOffset: 4 },
    onEmit: {
      RequestedOpen: () => Message.Toggled({ open: true }),
      RequestedClose: () => Message.Toggled({ open: false }),
      Settled: () => undefined,
    },
    view: (d) => {
      const trigger = d
        .trigger({
          element: h.button
            .attr("data-slot", "button")
            .class(buttonVariants({ size: "sm", variant: "outline" })),
        })
        .children(Icon(h, Plus), p.trigger);
      const form = h.form
        .class("flex flex-col gap-3")
        .on("submit", Message.Submitted(), { preventDefault: true })
        .children(
          h.div
            .class("flex items-center gap-2")
            .children(picker(h, p), d.initialFocus(field(h, p))),
          p.problem &&
            h.p
              .class("text-destructive text-sm")
              .attr("id", p.problemId)
              .children(p.problem),
          h.button
            .attrs({ type: "submit", "data-slot": "button" })
            .disabled(!p.canAdd)
            .class(buttonVariants({ size: "sm" }))
            .children(p.submit)
        );
      const popup = d
        .popup(
          h.div
            .attrs({
              "aria-label": p.trigger,
              "data-slot": "popover-content",
            })
            .class(
              "bg-popover text-popover-foreground w-64 p-4 origin-(--transform-origin) rounded-md border shadow-md outline-hidden transition-[opacity,scale] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
            )
        )
        .children(form);
      return h.div
        .class("contents")
        .children(
          trigger,
          d
            .portal(h.div)
            ?.children(
              d
                .positioner(
                  h.div.class(
                    "m-0 overflow-visible border-0 bg-transparent p-0"
                  )
                )
                .children(popup)
            )
        );
    },
  });

/** The color typed, and whether it can be added to the card. */
const proposed = (
  { colors }: ClientCard,
  { draft, saving }: typeof Model.Type
) => {
  const hex = parsePaletteHex(draft ?? "");
  // Another device can fill the palette while the form is open. Our own save
  // fills it too, optimistically, so that one doesn't count.
  const isFull = !saving && (colors?.length ?? 0) >= MAX_PALETTE_COLORS;
  const isTaken = !saving && hex !== null && paletteHasColor(colors, hex);
  return {
    canAdd: hex !== null && !(isTaken || saving || isFull),
    hex,
    isFull,
    isTaken,
  };
};

/** A palette's colors: press one to copy it, add one, or remove one. */
export const Palette = Html.component({
  name: "Palette",
  props: Schema.Struct({ card: PaletteCard }),
  model: Model,
  message: Message,
  reads: { i18n: I18n },
})
  .make({
    init: () => ({ draft: null, menu: null, saving: false }),
    update: {
      Added: ($, { ok }) =>
        $.evolve({ draft: ok ? null : $.model.draft, saving: false }),
      OpenedMenu: ($, { id }) => $.evolve({ menu: id }),
      PressedCopy: ($, { hex }) => {
        const t = $.reads.i18n.t("lib.clipboard");
        return $.run(
          CopyText.make({
            copied: t("copiedColor", { hex }),
            failed: t("copyFailed"),
            text: hex,
          })
        );
      },
      PressedRemove: ($, { hex }) =>
        $.evolve({ menu: null }).run(
          RemoveColor.make({ cardId: $.props.card.id, hex })
        ),
      Submitted: ($) => {
        const { canAdd, hex } = proposed($.props.card, $.model);
        return canAdd && hex
          ? $.evolve({ saving: true }).run(
              AddColor.make({ cardId: $.props.card.id, hex }).pipe(
                Command.map((ok) => Message.Added({ ok }))
              )
            )
          : $.model;
      },
      Toggled: ($, { open }) => $.evolve({ draft: open ? "" : null }),
      Typed: ($, { value }) =>
        $.model.saving ? $.model : $.evolve({ draft: value }),
    },
    view: (h, model) => {
      const { card } = h.props;
      const { draft, menu, saving } = model;
      const t = h.reads.i18n.t("cardPreviews.palette");
      const { canAdd, canEdit, canRemove } = paletteEditing(card);
      const swatches = (card.colors ?? []).map(({ hex }) => ({
        copy: t("copy", { hex }),
        hex,
        id: `palette-${card.id}-${hex.slice(1)}`,
        remove: t("remove", { hex }),
      }));
      const next = proposed(card, model);
      let problem: string | null = null;
      if (next.isFull) {
        problem = t("full");
      } else if (draft?.trim() && !next.hex) {
        problem = t("invalidHex");
      } else if (next.hex && next.isTaken) {
        problem = t("alreadyAdded", { hex: next.hex });
      }
      return h.div
        .class("flex min-h-full flex-col items-center justify-center gap-4")
        .children(
          swatches.length > 0
            ? swatchRow(h, {
                canRemove,
                menu,
                removeLabel: t("removeColor"),
                swatches,
              })
            : h.p
                .class("text-muted-foreground flex h-32 items-center")
                .children(t("empty")),
          canEdit &&
            (canAdd || draft !== null) &&
            addColor(h, {
              canAdd: next.canAdd,
              color: next.hex ?? DEFAULT_PICKER_HEX,
              label: t("hexCode"),
              open: draft !== null,
              pick: t("pickColor"),
              problem,
              problemId: `palette-${card.id}-problem`,
              saving,
              submit: t("add"),
              text: draft ?? "",
              trigger: t("addColor"),
            })
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(AddColor.layer, RemoveColor.layer, CopyText.layer)
    )
  );
