import "./palette.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Autocomplete } from "effect/ui/kit/Autocomplete";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import {
  Archive,
  ArrowDownUp,
  Download,
  FileText,
  FolderSearch,
  Hash,
  Heart,
  Import,
  Keyboard,
  LayoutGrid,
  LogOut,
  Palette,
  Plug,
  Search,
  Settings,
  ShieldCheck,
  Shuffle,
  Sparkles,
  SunMoon,
  Trash,
  Upload,
  UserRound,
} from "vadivam";
import { dialogBackdrop, dialogPopup } from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
import { kbdGroup, skeleton } from "@/components/ui/parts";
import { cardTypeIcons } from "@/lib/cardTypeIcons";

const icons = {
  ...cardTypeIcons,
  all: LayoutGrid,
  favorites: Heart,
  archive: Archive,
  trash: Trash,
  tags: Hash,
  settings: Settings,
  newNote: FileText,
  upload: Upload,
  import: Import,
  export: Download,
  toggleTheme: SunMoon,
  shuffle: Shuffle,
  shortcuts: Keyboard,
  emptyTrash: Trash,
  signOut: LogOut,
  account: UserRound,
  plan: Sparkles,
  appearance: Palette,
  integrations: Plug,
  security: ShieldCheck,
  data: ArrowDownUp,
  smart: FolderSearch,
  search: Search,
};
const Option = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  icon: Schema.Literals([
    "folder",
    ...(Object.keys(icons) as (keyof typeof icons)[]),
  ]),
  title: Schema.optional(Schema.String),
  host: Schema.optional(Schema.String),
  keys: Schema.optional(Schema.Array(Schema.String)),
  color: Schema.optional(Schema.String),
});
export type Option = typeof Option.Type;
const Props = Schema.Struct({
  open: Schema.Boolean,
  query: Schema.String,
  title: Schema.String,
  description: Schema.String,
  inputLabel: Schema.String,
  placeholder: Schema.String,
  resultsLabel: Schema.String,
  thenLabel: Schema.String,
  smart: Schema.String,
  noResults: Schema.String,
  loading: Schema.String,
  error: Schema.String,
  status: Schema.Literals(["idle", "loading", "error", "ready"]),
  groups: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      heading: Schema.String,
      options: Schema.Array(Option),
    })
  ),
});
const Action = UiSchema.TaggedEnum({
  Close: {},
  Closed: {},
  Query: { value: Schema.String },
  Pick: { value: Schema.String },
});
type H = Html.H<typeof Action.Type> & { readonly props: typeof Props.Type };
function contents(h: H, row: Option) {
  const glyph =
    row.icon === "folder"
      ? h.span
          .attr("aria-hidden", "true")
          .class("palette-glyph")
          .children(
            h.span.class("palette-folder-dot", row.color ?? "dot-empty")
          )
      : Icon(h, icons[row.icon], { class: row.color });
  const hint =
    row.keys &&
    row.keys.length > 0 &&
    kbdGroup(h, row.keys, {
      class: "palette-hint",
      key: "palette-hint-key",
      between: row.value.startsWith("view:") ? h.props.thenLabel : undefined,
    });
  return [
    glyph,
    row.icon === "smart" &&
      h.span.class("visually-hidden").children(h.props.smart),
    h.span
      .attr("dir", "auto")
      .class("truncate-in-row", row.host && "fill")
      .children(row.label),
    row.host && h.span.class("palette-detail").children(row.host),
    hint,
  ];
}
function cardStatus(h: H) {
  const p = h.props;
  if (p.status === "error") {
    return h.p.attr("role", "status").class("palette-status").children(p.error);
  }
  return h.div
    .attrs({ role: "status", "aria-label": p.loading })
    .class("palette-loading")
    .children(
      [0, 1, 2].map(() =>
        h.div
          .class("palette-loading-row")
          .children(
            skeleton(h, "palette-loading-icon"),
            skeleton(h, "palette-loading-text")
          )
      )
    );
}
function commands(h: H) {
  const p = h.props;
  // Autocomplete emits its label on pick. Use command IDs so duplicate titles
  // stay distinct. A label equal to the typed query would suppress the event.
  const items = p.groups.flatMap((group) =>
    group.options.map(({ value }) => ({
      group: group.id,
      value,
      label: value === p.query ? "" : value,
    }))
  );
  return Autocomplete(h, {
    props: {
      inline: true,
      open: false,
      autoHighlight: "always",
      filter: "none",
      mode: "none",
      items,
      value: p.query,
    },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => undefined,
      Settled: () => undefined,
      Highlighted: () => undefined,
      Updated: ({ value, reason }) =>
        reason === "item-press"
          ? Action.Pick({ value: value || p.query })
          : Action.Query({ value }),
    },
    view: (a) => {
      const input = a
        .inputGroup(
          h.div
            .attr("data-slot", "command-input-wrapper")
            .class("palette-field")
        )
        .children(
          Icon(h, Search, { class: "icon-md muted no-shrink" }),
          a.input(
            h.input
              .attrs({
                "aria-label": p.inputLabel,
                placeholder: p.placeholder,
                "data-slot": "command-input",
              })
              .class("palette-input")
          )
        );
      const groups = p.groups.map((group) =>
        a
          .group({
            group: group.id,
            element: h.div
              .attr("data-slot", "command-group")
              .class("palette-group"),
          })
          .children(
            a
              .groupLabel({
                group: group.id,
                element: h.div.class("palette-group-label"),
              })
              .children(group.heading),
            group.id === "cards" && p.status !== "ready" && cardStatus(h),
            group.options.map((row) =>
              a
                .item({
                  value: row.value,
                  element: h.div
                    .attrs({ title: row.title, "data-slot": "command-item" })
                    .class("highlightable palette-item"),
                })
                .children(...contents(h, row))
            )
          )
      );
      const list = a
        .list(
          h.div
            .attrs({
              "aria-label": p.resultsLabel,
              "data-slot": "command-list",
            })
            .class("palette-list")
        )
        .children(
          !groups.length &&
            a
              .empty(
                h.div.attr("data-slot", "command-empty").class("palette-empty")
              )
              .children(p.noResults),
          groups
        );
      return h.div
        .attr("data-slot", "command")
        .class("palette")
        .children(input, list);
    },
  });
}
export const PaletteView = Html.component({
  name: "CommandPalette",
  props: Props,
  model: Schema.Null,
  message: Action,
  events: Action,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) =>
    Dialog(h, {
      props: { open: h.props.open, finalFocus: false },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Action.Close(),
        Settled: ({ open }) => (open ? undefined : Action.Closed()),
      },
      view: (d) => {
        const portal = d.portal(h.div);
        if (!portal) {
          return h.div.class("no-box").children();
        }
        const backdrop = d
          .backdrop(
            h.div
              .attr("data-slot", "dialog-overlay")
              .class(dialogBackdrop, "palette-backdrop")
          )
          ?.children();
        const popup = d
          .popup(
            h.div
              .attr("data-slot", "dialog-content")
              .class(dialogPopup, "palette-popup")
          )
          .children(
            d.title(h.h2.class("visually-hidden")).children(h.props.title),
            d
              .description(h.p.class("visually-hidden"))
              .children(h.props.description),
            commands(h)
          );
        return h.div
          .class("no-box")
          .children(
            portal.children(
              backdrop,
              d.viewport(h.div.class("palette-viewport")).children(popup)
            )
          );
      },
    }),
});
