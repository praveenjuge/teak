import { Record, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import { Autocomplete } from "effect/ui/kit/Autocomplete";
import * as UiSchema from "effect/ui/UiSchema";
import { Search, X } from "vadivam";
import {
  SmartQueryChips,
  SmartQueryProps,
} from "@/components/folders/SmartQueryChips";
import { Icon } from "@/components/ui/Icon";
import { kbd } from "@/components/ui/parts";
import { LIBRARY_SEARCH_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import { loadPart } from "@/lib/loadPart";
import { MAX_URL_SEARCH_LENGTH } from "@/lib/searchUrlState";
import { filterIcons, moreFiltersClass, suggestionIcons } from "./filterChips";
import { searchFieldClassName } from "./searchFieldClass";

const Chip = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  ariaLabel: Schema.String,
  title: Schema.String,
  prefix: Schema.optional(Schema.String),
  dashed: Schema.optional(Schema.Boolean),
  excluded: Schema.optional(Schema.Boolean),
  icon: Schema.Literals([...Record.keys(filterIcons), "hex"] as const),
});
const Suggestion = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  detail: Schema.optional(Schema.String),
  complete: Schema.Boolean,
  icon: Schema.Literals(Record.keys(suggestionIcons)),
});
export const SearchFieldProps = Schema.Struct({
  id: Schema.String,
  /** A phone just opened the search, so the keyboard comes up. */
  opened: Schema.Boolean,
  query: Schema.String,
  placeholder: Schema.String,
  formLabel: Schema.String,
  suggestionsLabel: Schema.String,
  clear: Schema.NullOr(Schema.String),
  locked: Schema.NullOr(SmartQueryProps),
  chips: Schema.Array(Chip),
  overflow: Schema.Array(Chip),
  overflowLabel: Schema.String,
  /** The word being typed is a filter's value, so Enter takes the first. */
  completing: Schema.Boolean,
  groups: Schema.Array(
    Schema.Struct({ heading: Schema.String, items: Schema.Array(Suggestion) })
  ),
});

/** What the box asks its page for. */
export const searchFieldEvents = {
  Focus: {},
  Query: { value: Schema.String },
  Pick: { id: Schema.String },
  Enter: {},
  Backspace: {},
  Remove: { key: Schema.String },
  Clear: {},
};
const SearchFieldEvent = UiSchema.TaggedEnum(searchFieldEvents);
const Message = UiSchema.TaggedEnum({
  ...searchFieldEvents,
  Open: {},
  Close: {},
  ShowOverflow: {},
  TakeFocus: {},
});
type H = Html.H<typeof Message.Type> & {
  readonly props: typeof SearchFieldProps.Type;
};

const FilterMenu = Component.lazy("FilterMenu", () =>
  loadPart(
    () => import("./FilterMenu"),
    (module) => module.FilterMenu
  )
);

const searchInput = Html.ref("LibrarySearch", "input");

// Declarative WebMCP attributes (draft spec:
// https://webmachinelearning.github.io/webmcp/); browsers without WebMCP
// ignore them. WebMCP rejects duplicate tool names, so this one must differ
// from the ones lib/webmcp.ts registers.
const webMcpForm = {
  toolname: "teak_search_form",
  tooldescription:
    "Fill the Teak search box with a keyword query and submit it. Read-only; shows matching cards in the page.",
  toolautosubmit: "",
};

// Keeps focus, and a phone's keyboard, where it is.
const keepFocus = { preventDefault: "always" } as const;

const filterChip = (h: H, chip: typeof Chip.Type) =>
  h.button
    .key(chip.key)
    .attrs({ type: "button", "aria-label": chip.ariaLabel, title: chip.title })
    .class("filter-chip", chip.dashed ? "chip-dashed" : "filter-chip-solid")
    .on("mousedown", () => undefined, keepFocus)
    .on("click", Message.Remove({ key: chip.key }))
    .children(
      chip.icon === "hex"
        ? h.span
            .class("filter-menu-swatch")
            .style({ backgroundColor: chip.label })
        : Icon(h, filterIcons[chip.icon]),
      chip.prefix && h.span.class("muted no-shrink").children(chip.prefix),
      chip.excluded &&
        h.span
          .attr("aria-hidden", "true")
          .class("muted no-shrink")
          .children("−"),
      h.span
        .attr("dir", "auto")
        .class("one-line", chip.excluded && "muted")
        .children(chip.label),
      Icon(h, X, { class: "half-visible" })
    );

const moreFilters = (h: H, activated: boolean) => {
  const { overflow, overflowLabel } = h.props;
  const trigger = () =>
    h.button
      .attrs({
        type: "button",
        "aria-expanded": "false",
        "aria-haspopup": "menu",
        "aria-label": overflowLabel,
      })
      .class(moreFiltersClass)
      .on("mousedown", () => undefined, keepFocus)
      .on("click", Message.ShowOverflow())
      .on(
        "keydown",
        ({ key }) =>
          key === "ArrowDown" || key === "ArrowUp"
            ? Message.ShowOverflow()
            : undefined,
        { preventDefault: true }
      )
      .children(`+${overflow.length}`);
  return activated
    ? FilterMenu(h, {
        props: {
          label: overflowLabel,
          items: overflow.map(
            ({ key, ariaLabel, label, prefix, excluded, icon }) => ({
              value: key,
              ariaLabel,
              label,
              prefix,
              excluded,
              icon,
            })
          ),
        },
        onEmit: {
          Remove: ({ value }) => Message.Remove({ key: value }),
          Toggle: () => undefined,
        },
        fallback: trigger,
      })
    : trigger();
};

const suggestionRow = (h: H, row: typeof Suggestion.Type) => [
  Icon(h, suggestionIcons[row.icon], {
    class: "icon-md muted no-shrink",
  }),
  h.span
    .attr("dir", "auto")
    .class("truncate-fill", !row.complete && "mono")
    .children(row.label),
  row.detail && h.span.class("suggestion-detail").children(row.detail),
];

/**
 * The library's search box: its filter chips, the input, and the list that
 * completes filters while typing. The words and chips belong to the search
 * controller; this owns only whether its popups show.
 */
export const SearchField = Html.component({
  name: "SearchField",
  props: SearchFieldProps,
  model: Schema.Struct({ open: Schema.Boolean, overflow: Schema.Boolean }),
  message: Message,
  events: SearchFieldEvent,
}).make({
  init: () => ({ open: false, overflow: false }),
  onPropsChange: (props, previous) =>
    props.opened && !previous.opened ? Message.TakeFocus() : undefined,
  update: ($, message) => {
    switch (message._tag) {
      case "Open":
        return $.evolve({ open: true });
      case "Close":
        return $.evolve({ open: false });
      case "ShowOverflow":
        return $.evolve({ overflow: true });
      case "TakeFocus":
        // In the tap's own task: phones raise the keyboard only for that.
        return $.run(HtmlCommand.focus(searchInput, () => Component.noop));
      case "Query":
        return $.evolve({ open: message.value !== "" }).emit(message);
      default:
        return $.emit(message);
    }
  },
  view: (h, model) => {
    const p = h.props;
    const suggestions = p.groups.flatMap((group) =>
      group.items.map(({ id }) => ({
        group: group.heading,
        value: id,
        // A pick reports its label, so the label carries the id.
        label: id,
      }))
    );
    const hasChips = p.chips.length > 0 || p.locked !== null;
    return h.form
      .attrs({ "aria-label": p.formLabel, ...webMcpForm })
      .class("full-width")
      .on("submit", ({ fields }) => Message.Query({ value: fields.q ?? "" }))
      .children(
        Autocomplete(h, {
          props: {
            open: model.open && suggestions.length > 0,
            value: p.query,
            items: suggestions,
            mode: "none",
            filter: "none",
            autoHighlight: p.completing && "always",
            id: p.id,
            name: "q",
            anchor: `${p.id}-field`,
            sideOffset: 6,
          },
          onEmit: {
            RequestedOpen: () => Message.Open(),
            // A picked `site:` goes on to suggest its values.
            RequestedClose: ({ reason }) =>
              reason === "item-press" ? undefined : Message.Close(),
            Updated: ({ reason, value }) => {
              if (reason === "item-press") {
                return Message.Pick({ id: value });
              }
              // Escape only closes the list; the words stay.
              return reason === "input-change"
                ? Message.Query({ value })
                : undefined;
            },
            Highlighted: () => undefined,
            Settled: () => undefined,
          },
          view: (a) => {
            const input = a.input(
              h.input
                .ref(searchInput)
                .attrs({
                  "aria-keyshortcuts": "/",
                  "aria-label": p.placeholder,
                  "data-slot": "input",
                  [LIBRARY_SEARCH_ATTRIBUTE]: "",
                  maxlength: String(MAX_URL_SEARCH_LENGTH),
                  placeholder: p.placeholder,
                  toolparamdescription:
                    "Keyword query to filter the user's Teak cards.",
                  type: "search",
                })
                .class("search-input", hasChips && "search-input-phone")
                .on("focusin", Message.Focus())
                // With no list to close, the Autocomplete says nothing, and
                // suggestions that load later would open over the cards.
                .on("focusout", () =>
                  suggestions.length === 0 ? Message.Close() : undefined
                )
                // Beside the Autocomplete's own handler, which takes Enter
                // while a suggestion is highlighted.
                .on(
                  "keydown",
                  ({ composing, key }) => {
                    if (composing) {
                      return;
                    }
                    if (
                      key === "Enter" &&
                      !(a.open && a.highlighted !== null)
                    ) {
                      return Message.Enter();
                    }
                    return key === "Backspace" && p.query === ""
                      ? Message.Backspace()
                      : undefined;
                  },
                  { preventDefault: true }
                )
            );
            const field = h.label
              .attrs({
                "data-search-field": "",
                for: p.id,
                id: `${p.id}-field`,
              })
              .class(searchFieldClassName)
              .children(
                Icon(h, Search, {
                  class: "search-field-icon",
                }),
                p.locked && SmartQueryChips(h, { props: p.locked }),
                p.chips.length > 0 &&
                  h.div
                    .class("search-chips")
                    .children(p.chips.map((chip) => filterChip(h, chip))),
                p.overflow.length > 0 && moreFilters(h, model.overflow),
                input,
                p.clear === null
                  ? kbd(h, "/", "search-key")
                  : h.button
                      .attrs({ type: "button", "aria-label": p.clear })
                      .class("search-clear")
                      .on("mousedown", () => undefined, keepFocus)
                      .on("click", Message.Clear())
                      .children(Icon(h, X, { class: "icon-sm" }))
              );
            const rows = p.groups.map((group) =>
              a.group({ group: group.heading, element: h.div }).children(
                a
                  .groupLabel({
                    group: group.heading,
                    element: h.div.class("suggestion-heading"),
                  })
                  .children(group.heading),
                group.items.map((row) =>
                  a
                    .item({
                      value: row.id,
                      element: h.div.class("highlightable suggestion"),
                    })
                    .children(...suggestionRow(h, row))
                )
              )
            );
            const popup = a
              .popup(h.div.class("suggestions"))
              .children(
                a
                  .list(
                    h.div
                      .attr("aria-label", p.suggestionsLabel)
                      .class("suggestions-list")
                  )
                  .children(rows)
              );
            return h.div
              .class("no-box")
              .children(
                field,
                a.positioner(h.div.class("positioner")).children(popup)
              );
          },
        })
      );
  },
});
