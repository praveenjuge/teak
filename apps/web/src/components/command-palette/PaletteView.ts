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
          .class("flex size-4 shrink-0 items-center justify-center")
          .children(
            h.span.class(
              "inline-block size-[7px] shrink-0 rounded-full",
              row.color ?? "border-muted-foreground/50 border-[1.5px]"
            )
          )
      : Icon(h, icons[row.icon], { class: row.color });
  const hint =
    row.keys &&
    row.keys.length > 0 &&
    h.span
      .attr("aria-hidden", "true")
      .class("ml-auto inline-flex items-center gap-1 pointer-coarse:hidden")
      .children(
        row.keys.flatMap((key, i) => {
          const kbd = h.kbd
            .attr("data-slot", "kbd")
            .class(
              "bg-muted text-muted-foreground pointer-events-none inline-flex h-4 w-fit min-w-4 items-center justify-center rounded-sm border px-1 font-sans text-[10px] leading-none font-medium select-none"
            )
            .children(key);
          return i && row.value.startsWith("view:")
            ? [
                h.span
                  .class("text-muted-foreground text-xs")
                  .children(h.props.thenLabel),
                kbd,
              ]
            : [kbd];
        })
      );
  return [
    glyph,
    row.icon === "smart" && h.span.class("sr-only").children(h.props.smart),
    h.span
      .attr("dir", "auto")
      .class("min-w-0 truncate", row.host && "flex-1")
      .children(row.label),
    row.host &&
      h.span
        .class("text-muted-foreground max-w-[40%] shrink-0 truncate text-xs")
        .children(row.host),
    hint,
  ];
}
function cardStatus(h: H) {
  const p = h.props;
  if (p.status === "error") {
    return h.p
      .attr("role", "status")
      .class("text-muted-foreground px-2 py-1 text-[13px]")
      .children(p.error);
  }
  return h.div
    .attrs({ role: "status", "aria-label": p.loading })
    .class("space-y-1 px-2 py-1")
    .children(
      [0, 1, 2].map(() =>
        h.div
          .class("flex h-7 items-center gap-2")
          .children(
            h.div.class("bg-accent size-4 animate-pulse rounded-sm"),
            h.div.class("bg-accent h-3.5 w-2/3 animate-pulse rounded-md")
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
            .class("flex h-10 items-center gap-2 border-b px-3")
        )
        .children(
          Icon(h, Search, { class: "text-muted-foreground size-4 shrink-0" }),
          a.input(
            h.input
              .attrs({
                "aria-label": p.inputLabel,
                placeholder: p.placeholder,
                "data-slot": "command-input",
              })
              .class(
                "placeholder:text-muted-foreground flex h-10 w-full rounded-md bg-transparent py-3 text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
              )
          )
        );
      const groups = p.groups.map((group) =>
        a
          .group({
            group: group.id,
            element: h.div
              .attr("data-slot", "command-group")
              .class("text-foreground px-1 py-0.5"),
          })
          .children(
            a
              .groupLabel({
                group: group.id,
                element: h.div.class(
                  "text-muted-foreground px-2 pt-1.5 pb-0.5 text-[11px] font-medium"
                ),
              })
              .children(group.heading),
            group.id === "cards" && p.status !== "ready" && cardStatus(h),
            group.options.map((row) =>
              a
                .item({
                  value: row.value,
                  element: h.div
                    .attrs({ title: row.title, "data-slot": "command-item" })
                    .class(
                      "data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1 text-[13px] outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
                    ),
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
            .class(
              "max-h-[min(50vh,360px)] scroll-py-1 overflow-x-hidden overflow-y-auto pb-1"
            )
        )
        .children(
          !groups.length &&
            a
              .empty(
                h.div
                  .attr("data-slot", "command-empty")
                  .class("text-muted-foreground py-4 text-center text-[13px]")
              )
              .children(p.noResults),
          groups
        );
      return h.div
        .attr("data-slot", "command")
        .class(
          "bg-popover text-popover-foreground flex h-full w-full flex-col overflow-hidden"
        )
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
          return h.div.class("contents").children();
        }
        const backdrop = d
          .backdrop(
            h.div
              .attr("data-slot", "dialog-overlay")
              .class(
                dialogBackdrop,
                "bg-black/50 duration-150 dark:bg-black/80"
              )
          )
          ?.children();
        const popup = d
          .popup(
            h.div
              .attr("data-slot", "dialog-content")
              .class(
                dialogPopup,
                "max-w-[520px] overflow-hidden rounded-xl duration-150"
              )
          )
          .children(
            d.title(h.h2.class("sr-only")).children(h.props.title),
            d.description(h.p.class("sr-only")).children(h.props.description),
            commands(h)
          );
        return h.div
          .class("contents")
          .children(
            portal.children(
              backdrop,
              d
                .viewport(
                  h.div.class(
                    "fixed inset-0 grid items-start justify-items-center px-2 pt-[20vh]"
                  )
                )
                .children(popup)
            )
          );
      },
    }),
});
