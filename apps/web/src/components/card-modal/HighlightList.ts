import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { Ellipsis, Trash } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { type CardHighlight, isAnchored } from "@/hooks/cardHighlights";
import { CardHighlights } from "@/lib/cardSchema";
import { I18n } from "@/lib/i18n";

const Message = UiSchema.TaggedEnum({
  Jumped: { id: Schema.String },
  ToggledMenu: { trigger: Schema.NullOr(Schema.String) },
  Removed: { id: Schema.String },
});
const Events = UiSchema.TaggedEnum({
  Jumped: { id: Schema.String },
  Removed: { id: Schema.String },
});

function passage(
  h: Html.H<typeof Message.Type>,
  row: CardHighlight,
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
  return isAnchored(row)
    ? h.button
        .attr("type", "button")
        .class(
          "hover:bg-foreground/5 focus-visible:ring-ring flex w-full min-w-0 flex-col rounded-md py-1.5 pr-7 pl-1 text-left transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none"
        )
        .disabled(!canJump)
        .on("click", Message.Jumped({ id: row.id }))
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

/** The passages highlighted in a card's article, each with a menu. */
export const HighlightList = Html.component({
  name: "CardHighlights",
  props: Schema.Struct({
    canJump: Schema.Boolean,
    canRemove: Schema.Boolean,
    hasArticle: Schema.Boolean,
    items: CardHighlights,
  }),
  model: Schema.Struct({
    /** The button whose menu is open. */
    menu: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  reads: { i18n: I18n },
}).make({
  init: () => ({ menu: null }),
  update: {
    Jumped: ($, event) => $.emit(event),
    Removed: ($, event) => $.evolve({ menu: null }).emit(event),
    ToggledMenu: ($, { trigger }) => $.evolve({ menu: trigger }),
  },
  view: (h, { menu }) => {
    const { canJump, canRemove, hasArticle, items } = h.props;
    const { t } = h.reads.i18n;
    const words = t("cardModal.panel");
    const removeLabel = t("common")("remove");
    const missing = words(
      hasArticle ? "highlightNotFound" : "highlightWaiting"
    );
    const active = canRemove
      ? items.find((item) => h.id(item.id) === menu)
      : undefined;
    return Menu(h, {
      props: {
        open: Boolean(active),
        triggerId: active ? menu : null,
        align: "end",
        sideOffset: 4,
        modal: false,
        items: [{ value: "remove", label: removeLabel }],
      },
      onEmit: {
        RequestedOpen: ({ triggerId }) =>
          Message.ToggledMenu({ trigger: triggerId }),
        RequestedClose: () => Message.ToggledMenu({ trigger: null }),
        Picked: () => (active ? Message.Removed({ id: active.id }) : undefined),
        Settled: () => undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) => {
        const list = h.ul.class("-mx-1 space-y-1").children(
          ...items.map((row) =>
            h.li
              .key(row.id)
              .class("group/highlight relative")
              .children(
                passage(h, row, canJump, missing),
                canRemove &&
                  m
                    .trigger({
                      element: h.button
                        .attrs({
                          id: h.id(row.id),
                          "aria-label": words("highlightActions"),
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
        if (!canRemove) {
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
            removeLabel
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
