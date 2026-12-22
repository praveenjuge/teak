import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  Circle,
  Combine,
  Ellipsis,
  Hash,
  Pencil,
  Search,
  Trash,
} from "vadivam";
import { searchFieldClassName } from "@/components/search/searchFieldClass";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { LIBRARY_SEARCH_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import {
  follow,
  link,
  linkMessages,
  navigationCommands,
} from "@/lib/navigation";

const popup =
  "bg-popover text-popover-foreground max-h-(--available-height) w-44 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border p-1 shadow-md outline-none transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0";
const positioner = "m-0 overflow-visible border-0 bg-transparent p-0";
const itemClass =
  "relative flex cursor-default select-none items-center gap-2 text-sm outline-hidden data-highlighted:bg-accent data-highlighted:text-accent-foreground";
const grid = "grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3";
const SKELETON_WIDTHS = ["42%", "28%", "56%", "34%", "48%", "24%"];
export const TagSort = Schema.Literals(["count", "name"]);
export type TagSort = typeof TagSort.Type;
export const findTagInput = Html.ref("FindTag", "input");

/** The page's search box. `typed` makes the message what is typed sends. */
export const findTags = <M>(
  h: Html.H<M>,
  label: string,
  query: string,
  typed: (value: string) => M
) =>
  h.form
    .attr("aria-label", label)
    .class("max-w-44 min-w-0 flex-1 sm:max-w-none")
    .on("submit", () => undefined, { preventDefault: "always" })
    .children(
      h.div.class(searchFieldClassName).children(
        Icon(h, Search, {
          class:
            "text-muted-foreground group-focus-within/search:text-foreground size-4 shrink-0",
        }),
        h.input
          .attrs({
            "aria-keyshortcuts": "/",
            "aria-label": label,
            autocapitalize: "off",
            autocorrect: "off",
            placeholder: label,
            [LIBRARY_SEARCH_ATTRIBUTE]: "",
            type: "search",
            "data-slot": "input",
          })
          .class(
            "selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground flex w-full py-1 outline-none h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0.5 text-sm shadow-none focus-visible:ring-0 focus-visible:outline-none dark:bg-transparent [&::-webkit-search-cancel-button]:hidden"
          )
          .ref(findTagInput)
          .value(query)
          .on("input", ({ value }) => typed(value))
      )
    );

const SortAction = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Picked: { value: TagSort },
});
export const SortTags = Html.component({
  name: "SortTags",
  model: Schema.Struct({ open: Schema.Boolean }),
  props: Schema.Struct({
    sort: TagSort,
    label: Schema.String,
    by: Schema.String,
    name: Schema.String,
    count: Schema.String,
  }),
  message: SortAction,
  events: Schema.TaggedStruct("Picked", { value: TagSort }),
}).make({
  init: () => ({ open: false }),
  update: {
    Toggle: ($, { open }) => $.evolve({ open }),
    Picked: ($, event) => $.emit(event),
  },
  view: (h, { open }) => {
    const p = h.props;
    const items = (["count", "name"] as const).map((value) => ({
      value,
      label: p[value],
      checked: value === p.sort,
    }));
    return Menu(h, {
      props: { open, items, align: "end", sideOffset: 4 },
      onEmit: {
        RequestedOpen: () => SortAction.Toggle({ open: true }),
        RequestedClose: () => SortAction.Toggle({ open: false }),
        Picked: ({ value }) =>
          value === "count" || value === "name"
            ? SortAction.Picked({ value })
            : undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
      },
      view: (m) => {
        const trigger = m
          .trigger({
            element: h.button
              .attr("aria-label", p.label)
              .class(
                buttonVariants({ variant: "ghost" }),
                "text-muted-foreground hover:text-foreground h-9 shrink-0 gap-1.5 px-2.5 font-normal max-lg:w-9 max-lg:px-0"
              ),
          })
          .children(
            Icon(h, p.sort === "name" ? ArrowDownAZ : ArrowDownWideNarrow, {
              class:
                p.sort === "name"
                  ? "size-4 text-primary transition-colors duration-150"
                  : "size-4 transition-colors duration-150",
            }),
            h.span
              .attr("aria-hidden", "true")
              .class("max-lg:hidden")
              .children(p.label)
          );
        const choices = items.map(({ value, label }) =>
          m
            .radioItem({
              element: h.div.class(itemClass, "rounded-sm py-1.5 pr-2 pl-8"),
              value,
              closeOnClick: true,
            })
            .children(
              m
                .radioItemIndicator({
                  element: h.span.class(
                    "pointer-events-none absolute left-2 flex size-3.5 items-center justify-center"
                  ),
                  value,
                })
                ?.children(Icon(h, Circle, { class: "size-2 fill-current" })),
              label
            )
        );
        const menu = m
          .popup(h.div.class(popup))
          .children(
            h.div
              .class("text-muted-foreground px-2 py-1.5 text-xs font-normal")
              .children(p.by),
            m.radioGroup(h.div).children(choices)
          );
        return h.div
          .class("contents")
          .children(
            trigger,
            m.positioner(h.div.class(positioner)).children(menu)
          );
      },
    });
  },
});

const Row = Schema.Struct({
  name: Schema.String,
  display: Schema.String,
  label: Schema.String,
  more: Schema.String,
  count: Schema.String,
  /** Its cards, as a path of the app. */
  to: Schema.String,
  id: Schema.String,
});
const Event = UiSchema.TaggedEnum({
  Retry: {},
  Clear: {},
  More: {},
  Manage: {
    name: Schema.String,
    mode: Schema.Literals(["rename", "merge", "delete"]),
  },
});
const Action = UiSchema.TaggedEnum({
  ...linkMessages,
  Retry: {},
  Clear: {},
  More: {},
  Menu: { id: Schema.NullOr(Schema.String) },
  Manage: {
    name: Schema.String,
    mode: Schema.Literals(["rename", "merge", "delete"]),
  },
});
const Props = Schema.Struct({
  rows: Schema.Array(Row),
  failed: Schema.Boolean,
  loading: Schema.Boolean,
  empty: Schema.Boolean,
  loadFailed: Schema.String,
  retry: Schema.String,
  loadingLabel: Schema.String,
  noTags: Schema.String,
  noTagsDescription: Schema.String,
  noMatches: Schema.String,
  clear: Schema.String,
  list: Schema.String,
  more: Schema.NullOr(Schema.String),
  rename: Schema.String,
  merge: Schema.String,
  delete: Schema.String,
});
type H = Html.H<typeof Action.Type>;
type Data = typeof Props.Type;
function tagLink(h: H, row: typeof Row.Type) {
  return link(h, row.to)
    .attr("aria-label", row.label)
    .class(
      "focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 outline-none focus-visible:ring-2 focus-visible:ring-inset"
    )
    .children(
      Icon(h, Hash, {
        class: "text-muted-foreground size-4 shrink-0 opacity-60",
      }),
      h.span
        .class("truncate text-sm font-medium")
        .attr("dir", "auto")
        .children(row.display),
      " ",
      h.span
        .class(
          "text-muted-foreground ml-auto shrink-0 pl-3 text-sm tabular-nums"
        )
        .children(row.count)
    );
}

function table(h: H, p: Data, id: string | null) {
  const current = p.rows.find((row) => row.id === id);
  const items = (["rename", "merge", "delete"] as const).map((value) => ({
    value,
    label: p[value],
  }));
  return Menu(h, {
    props: {
      open: !!current,
      triggerId: current?.id,
      items,
      align: "end",
      sideOffset: 4,
    },
    onEmit: {
      RequestedOpen: ({ triggerId }) => Action.Menu({ id: triggerId }),
      RequestedClose: () => Action.Menu({ id: null }),
      Picked: ({ value }) =>
        current &&
        (value === "rename" || value === "merge" || value === "delete")
          ? Action.Manage({ name: current.name, mode: value })
          : undefined,
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
    },
    view: (m) => {
      const rows = p.rows.map((row) => {
        const active = row.id === id;
        const trigger = m.trigger({
          element: h.button
            .attrs({ id: row.id, "aria-label": row.more })
            .class(
              buttonVariants({ size: "icon", variant: "ghost" }),
              "text-muted-foreground hover:text-foreground mr-2 size-8 shrink-0 transition-opacity",
              !active &&
                "md:group-focus-within/row:opacity-100 md:group-hover/row:opacity-100 md:focus-visible:opacity-100 md:pointer-fine:opacity-0"
            ),
        });
        return h.li
          .key(row.name)
          .class(
            "group/row hover:bg-muted/40 flex items-center rounded-xl border transition-colors",
            active ? "bg-muted/40" : "bg-card"
          )
          .children(
            tagLink(h, row),
            trigger.children(Icon(h, Ellipsis, { class: "size-4" }))
          );
      });
      const action = (
        value: "rename" | "merge" | "delete",
        icon: typeof Pencil
      ) =>
        m
          .item({
            value,
            element: h.div.class(
              itemClass,
              "rounded-md px-2 py-1.5",
              value === "delete" &&
                "text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive dark:data-highlighted:bg-destructive/20"
            ),
          })
          .children(
            Icon(h, icon, {
              class:
                value === "delete" ? "size-4" : "text-muted-foreground size-4",
            }),
            p[value]
          );
      const menu = m
        .popup(h.div.class(popup))
        .children(
          action("rename", Pencil),
          action("merge", Combine),
          m.separator(h.div.class("bg-border -mx-1 my-1 h-px")),
          action("delete", Trash)
        );
      return h.div
        .class("contents")
        .children(
          h.ul.class(grid).attr("aria-label", p.list).children(rows),
          m.positioner(h.div.class(positioner)).children(menu)
        );
    },
  });
}

function fallback(h: H, p: Data) {
  if (p.loading) {
    return h.ul
      .attr("aria-label", p.loadingLabel)
      .class(grid)
      .children(
        SKELETON_WIDTHS.map((width) =>
          h.li
            .class(
              "bg-card flex items-center gap-3 rounded-xl border px-4 py-3.5"
            )
            .children(
              h.div.class("bg-accent animate-pulse size-4 rounded"),
              h.div
                .class("bg-accent animate-pulse rounded-md h-4")
                .style({ width }),
              h.div.class("bg-accent animate-pulse rounded-md ml-auto h-4 w-8")
            )
        )
      );
  }
  if (p.empty) {
    return h.div
      .class(
        "bg-card flex flex-col items-center rounded-xl border px-6 py-16 text-center"
      )
      .children(
        h.div
          .class(
            "bg-muted mb-4 flex size-10 items-center justify-center rounded-full"
          )
          .children(Icon(h, Hash, { class: "text-muted-foreground size-5" })),
        h.p.class("font-medium").children(p.noTags),
        h.p
          .class("text-muted-foreground mt-1 max-w-xs text-sm")
          .children(p.noTagsDescription)
      );
  }
  return h.div
    .attr("role", p.failed ? "alert" : undefined)
    .class(
      "bg-card flex flex-col items-center gap-4 rounded-xl border px-6 py-12 text-center"
    )
    .children(
      h.p
        .class("text-muted-foreground text-sm")
        .children(p.failed ? p.loadFailed : p.noMatches),
      h.button
        .attr("type", "button")
        .class(buttonVariants({ variant: "outline" }))
        .on("click", p.failed ? Action.Retry() : Action.Clear())
        .children(p.failed ? p.retry : p.clear)
    );
}

export const TagList = Html.component({
  name: "TagList",
  props: Props,
  model: Schema.Struct({ id: Schema.NullOr(Schema.String) }),
  message: Action,
  events: Event,
})
  .make({
    init: () => ({ id: null }),
    onPropsChange: (next, prev) =>
      next.rows.length === prev.rows.length &&
      next.rows.every((row, i) => row.id === prev.rows[i].id)
        ? undefined
        : Action.Menu({ id: null }),
    update: {
      Approached: ($, message) => $.run(follow(message)),
      Followed: ($, message) => $.run(follow(message)),
      Clear: ($, event) => $.emit(event),
      Manage: ($, event) => $.emit(event),
      Menu: ($, { id }) => $.evolve({ id }),
      More: ($, event) => $.emit(event),
      Retry: ($, event) => $.emit(event),
    },
    view: (h, { id }) =>
      h.div.children(
        h.props.rows.length ? table(h, h.props, id) : fallback(h, h.props),
        h.props.more &&
          h.div.class("mt-4 flex justify-center").children(
            h.button
              .attr("type", "button")
              .class(
                buttonVariants({ size: "sm", variant: "ghost" }),
                "text-muted-foreground"
              )
              .on("click", Action.More())
              .children(h.props.more)
          )
      ),
  })
  .pipe(Component.provide(navigationCommands));
