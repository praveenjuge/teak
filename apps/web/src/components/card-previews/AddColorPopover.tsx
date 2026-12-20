import { useTranslations } from "@teak/i18n/react";
import { parsePaletteHex } from "@teak/shared/utils/colorUtils";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Popover } from "effect/ui/kit/Popover";
import * as UiSchema from "effect/ui/UiSchema";
import { useId, useState } from "react";
import { Plus } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { ClientCard } from "@/lib/cardTypes";
import { paletteHasColor } from "@/lib/paletteColors";
import { fire } from "@/lib/scoped";

const DEFAULT_PICKER_HEX = "#FF5500";

interface AddColorPopoverProps {
  colors: ClientCard["colors"];
  draft: string | null;
  isFull?: boolean;
  onAddColor: (hex: string) => Effect.Effect<boolean>;
  setDraft: (draft: string | null) => void;
}

export function AddColorPopover({
  colors,
  isFull = false,
  onAddColor,
  draft,
  setDraft,
}: AddColorPopoverProps) {
  const t = useTranslations("cardPreviews.palette");

  const open = draft !== null;
  const text = draft ?? "";
  const [saving, setSaving] = useState(false);
  const problemId = useId();

  const hex = parsePaletteHex(text);
  const isTaken = !saving && hex !== null && paletteHasColor(colors, hex);
  // Another device can fill the palette while this popover is open. Our own
  // save fills it too, optimistically, so that one doesn't count.
  const isFullNow = isFull && !saving;
  let problem: string | null = null;
  if (isFullNow) {
    problem = t("full");
  } else if (text.trim() && !hex) {
    problem = t("invalidHex");
  } else if (hex && isTaken) {
    problem = t("alreadyAdded", { hex });
  }
  const canAdd = hex !== null && !isTaken && !saving && !isFullNow;

  const save = (value: string) =>
    Effect.suspend(() => {
      setSaving(true);
      return onAddColor(value);
    }).pipe(
      Effect.tap((added) =>
        Effect.sync(() => {
          if (added) {
            setDraft(null);
          }
        })
      ),
      Effect.ensuring(Effect.sync(() => setSaving(false)))
    );

  if (isFull && !open) {
    return null;
  }
  return (
    <EffectView
      component={Picker}
      onEmit={(event) => {
        switch (event._tag) {
          case "Toggle":
            setDraft(event.open ? "" : null);
            break;
          case "Input":
            if (!saving) {
              setDraft(event.value);
            }
            break;
          case "Submit":
            if (canAdd && hex) {
              fire(save(hex));
            }
            break;
          default:
            break;
        }
      }}
      props={{
        open,
        text,
        saving,
        canAdd,
        problem,
        problemId,
        color: hex ?? DEFAULT_PICKER_HEX,
        trigger: t("addColor"),
        submit: t("add"),
        pick: t("pickColor"),
        label: t("hexCode"),
      }}
    />
  );
}

const Action = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Input: { value: Schema.String },
  Submit: {},
});
const Props = Schema.Struct({
  open: Schema.Boolean,
  text: Schema.String,
  saving: Schema.Boolean,
  canAdd: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  problemId: Schema.String,
  color: Schema.String,
  trigger: Schema.String,
  submit: Schema.String,
  pick: Schema.String,
  label: Schema.String,
});
type H = Html.H<typeof Action.Type>;
type Data = typeof Props.Type;

function picker(h: H, p: Data) {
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
          Action.Input({ value: value.toUpperCase() })
        )
    );
}

function field(h: H, p: Data) {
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
    .on("input", ({ value }) => Action.Input({ value }));
}

const Picker = Html.component({
  name: "AddColorPopover",
  props: Props,
  model: Schema.Null,
  message: Action,
  events: Action,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const p = h.props;
    return Popover(h, {
      props: { open: p.open, side: "bottom", align: "center", sideOffset: 4 },
      onEmit: {
        RequestedOpen: () => Action.Toggle({ open: true }),
        RequestedClose: () => Action.Toggle({ open: false }),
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
          .on("submit", Action.Submit(), { preventDefault: true })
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
  },
});
