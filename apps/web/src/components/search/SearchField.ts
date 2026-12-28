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
    .class(
      "inline-flex h-6 max-w-80 min-w-12 shrink items-center gap-1 rounded-md px-1.5 text-xs transition-colors [&_svg]:size-3 [&_svg]:shrink-0",
      chip.dashed
        ? "text-muted-foreground border border-dashed"
        : "bg-background text-foreground ring-border/70 hover:bg-accent shadow-xs ring-1"
    )
    .on("mousedown", () => undefined, keepFocus)
    .on("click", Message.Remove({ key: chip.key }))
    .children(
      chip.icon === "hex"
        ? h.span
            .class("size-3 shrink-0 rounded-full border")
            .style({ backgroundColor: chip.label })
        : Icon(h, filterIcons[chip.icon]),
      chip.prefix &&
        h.span.class("text-muted-foreground shrink-0").children(chip.prefix),
      chip.excluded &&
        h.span
          .attr("aria-hidden", "true")
          .class("text-muted-foreground shrink-0")
          .children("−"),
      h.span
        .attr("dir", "auto")
        .class("truncate", chip.excluded && "text-muted-foreground")
        .children(chip.label),
      Icon(h, X, { class: "opacity-50" })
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
    class: "text-muted-foreground size-4 shrink-0",
  }),
  h.span
    .attr("dir", "auto")
    .class("min-w-0 flex-1 truncate", !row.complete && "font-mono text-[13px]")
    .children(row.label),
  row.detail &&
    h.span
      .class(
        "text-muted-foreground min-w-0 shrink truncate text-xs tabular-nums"
      )
      .children(row.detail),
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
      .class("w-full")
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
                .class(
                  "selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground flex h-full w-full min-w-20 flex-1 rounded-none border-0 bg-transparent px-0.5 py-1 text-sm shadow-none outline-none focus-visible:ring-0 focus-visible:outline-none dark:bg-transparent [&::-webkit-search-cancel-button]:hidden",
                  hasChips &&
                    "max-sm:min-w-10 max-sm:placeholder:text-transparent"
                )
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
                  class:
                    "text-muted-foreground group-focus-within/search:text-foreground size-4 shrink-0",
                }),
                p.locked && SmartQueryChips(h, { props: p.locked }),
                p.chips.length > 0 &&
                  h.div
                    .class(
                      "flex min-w-0 shrink items-center gap-1 overflow-hidden"
                    )
                    .children(p.chips.map((chip) => filterChip(h, chip))),
                p.overflow.length > 0 && moreFilters(h, model.overflow),
                input,
                p.clear === null
                  ? kbd(
                      h,
                      "/",
                      "bg-background group-focus-within/search:hidden max-sm:hidden pointer-coarse:hidden"
                    )
                  : h.button
                      .attrs({ type: "button", "aria-label": p.clear })
                      .class(
                        "text-muted-foreground hover:bg-accent hover:text-foreground flex size-6 shrink-0 items-center justify-center rounded-md"
                      )
                      .on("mousedown", () => undefined, keepFocus)
                      .on("click", Message.Clear())
                      .children(Icon(h, X, { class: "size-3.5" }))
              );
            const rows = p.groups.map((group) =>
              a.group({ group: group.heading, element: h.div }).children(
                a
                  .groupLabel({
                    group: group.heading,
                    element: h.div.class(
                      "text-muted-foreground px-2 pt-2 pb-1 text-xs font-medium"
                    ),
                  })
                  .children(group.heading),
                group.items.map((row) =>
                  a
                    .item({
                      value: row.id,
                      element: h.div.class(
                        "data-highlighted:bg-accent data-highlighted:text-accent-foreground flex min-h-9 cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm select-none"
                      ),
                    })
                    .children(...suggestionRow(h, row))
                )
              )
            );
            const popup = a
              .popup(
                h.div.class(
                  "bg-popover text-popover-foreground max-h-[min(20rem,var(--available-height))] w-(--anchor-width) overflow-y-auto overscroll-contain rounded-lg border p-1 shadow-md outline-none transition-[opacity,scale] duration-100 data-starting-style:scale-95 data-starting-style:opacity-0"
                )
              )
              .children(
                a
                  .list(
                    h.div
                      .attr("aria-label", p.suggestionsLabel)
                      .class("outline-none")
                  )
                  .children(rows)
              );
            return h.div
              .class("contents")
              .children(
                field,
                a
                  .positioner(
                    h.div.class(
                      "m-0 overflow-visible border-0 bg-transparent p-0"
                    )
                  )
                  .children(popup)
              );
          },
        })
      );
  },
});
