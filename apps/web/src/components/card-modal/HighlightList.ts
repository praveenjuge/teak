import "./open-card.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { Ellipsis, Trash } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { type CardHighlight, isAnchored } from "@/lib/cardHighlights";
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
    h.span.class("highlight-quote").attr("dir", "auto").children(row.quote),
    row.note &&
      h.span
        .class("highlight-list-note")
        .attr("dir", "auto")
        .children(row.note),
  ];
  return isAnchored(row)
    ? h.button
        .attr("type", "button")
        .class("highlight-passage-button")
        .disabled(!canJump)
        .on("click", Message.Jumped({ id: row.id }))
        .children(...text)
    : h.div
        .class("highlight-passage")
        .children(
          ...text,
          h.span.class("highlight-list-hint").children(missing)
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
        const list = h.ul.class("highlight-list").children(
          ...items.map((row) =>
            h.li
              .key(row.id)
              .class("highlight-item")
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
                        .class("highlight-item-remove"),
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
              "menu-item highlightable highlight-remove-choice"
            ),
          })
          .children(
            Icon(h, Trash, { class: "icon-md muted no-shrink" }),
            removeLabel
          );
        const popup = m
          .popup(h.div.class("menu menu-compact"))
          .children(remove);
        return h.div
          .class("no-box")
          .children(
            list,
            m.positioner(h.div.class("positioner")).children(popup)
          );
      },
    });
  },
});
