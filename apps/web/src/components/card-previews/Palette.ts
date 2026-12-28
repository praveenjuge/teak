import "./previews.css";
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
import { OpenedCard } from "@/lib/cardSchema";
import type { ClientCard } from "@/lib/cardTypes";
import { CopyText } from "@/lib/clipboardCommand";
import { I18n } from "@/lib/i18n";
import { paletteEditing, paletteHasColor } from "@/lib/paletteColors";
import { AddColor, RemoveColor } from "./paletteCommands";

const DEFAULT_PICKER_HEX = "#FF5500";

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
      .class("swatch-copy")
      .style({ backgroundColor: hex })
      .on("click", Message.PressedCopy({ hex }))
      .children(h.span.class("swatch-code").children(hex)),
    canRemove &&
      h.button
        .attrs({ "aria-label": remove, title: remove, type: "button" })
        .class("swatch-remove")
        .on("click", Message.PressedRemove({ hex }))
        .children(Icon(h, X, { class: "icon-sm" })),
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
        const swatch = h.div.key(c.id).attr("id", c.id).class("swatch");
        return (
          canRemove ? m.trigger(swatch.attr("tabindex", "-1")) : swatch
        ).children(buttons(h, c, canRemove));
      });
      const popup = m.popup(h.div.class("menu menu-compact")).children(
        m
          .item({
            value: "remove",
            element: h.div.class("menu-item highlightable swatch-menu-item"),
          })
          .children(removeLabel)
      );
      return h.div
        .class("swatch-row")
        .children(
          colors,
          m.backdrop(h.div.class("swatch-row-overlay"))?.children(),
          m.positioner(h.div.class("positioner")).children(popup)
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
    .class("color-picker")
    .style({ backgroundColor: p.color })
    .children(
      h.span.class("visually-hidden").children(p.pick),
      h.input
        .attr("type", "color")
        .class("color-picker-input")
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
    .class("input color-code-input")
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
        .class("color-form")
        .on("submit", Message.Submitted(), { preventDefault: true })
        .children(
          h.div
            .class("row")
            .children(picker(h, p), d.initialFocus(field(h, p))),
          p.problem &&
            h.p.class("error-text").attr("id", p.problemId).children(p.problem),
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
            .class("color-popover")
        )
        .children(form);
      return h.div
        .class("no-box")
        .children(
          trigger,
          d
            .portal(h.div)
            ?.children(d.positioner(h.div.class("positioner")).children(popup))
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
  props: Schema.Struct({ card: OpenedCard }),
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
      return h.div.class("palette-preview").children(
        swatches.length > 0
          ? swatchRow(h, {
              canRemove,
              menu,
              removeLabel: t("removeColor"),
              swatches,
            })
          : h.p.class("palette-preview-empty").children(t("empty")),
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
