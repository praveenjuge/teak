import "@/components/tags/tags.css";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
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
import { focusOnceLost } from "@/lib/returnFocus";
import {
  follow,
  link,
  linkMessages,
  navigationCommands,
} from "@/lib/navigation";

const LIST_ATTRIBUTE = "data-tag-list";
const popup = "menu popup-scroll tag-menu";
const positioner = "positioner";
const itemClass = "menu-item highlightable";
const grid = "tag-grid";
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
    .class("tag-search")
    .on("submit", () => undefined, { preventDefault: "always" })
    .children(
      h.div.class(searchFieldClassName).children(
        Icon(h, Search, {
          class: "search-field-icon",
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
          .class("tag-search-input")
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
              .class(buttonVariants({ variant: "ghost" }), "tag-sort"),
          })
          .children(
            Icon(h, p.sort === "name" ? ArrowDownAZ : ArrowDownWideNarrow, {
              class:
                p.sort === "name" ? "tag-sort-icon-active" : "tag-sort-icon",
            }),
            h.span
              .attr("aria-hidden", "true")
              .class("desktop-only")
              .children(p.label)
          );
        const choices = items.map(({ value, label }) =>
          m
            .radioItem({
              element: h.div.class(itemClass, "tag-sort-choice"),
              value,
              closeOnClick: true,
            })
            .children(
              m
                .radioItemIndicator({
                  element: h.span.class("menu-check"),
                  value,
                })
                ?.children(Icon(h, Circle, { class: "icon-dot" })),
              label
            )
        );
        const menu = m
          .popup(h.div.class(popup))
          .children(
            h.div.class("menu-label").children(p.by),
            m.radioGroup(h.div).children(choices)
          );
        return h.div
          .class("no-box")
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
  Clear: {},
  More: {},
  Manage: {
    name: Schema.String,
    mode: Schema.Literals(["rename", "merge", "delete"]),
  },
});
const Action = UiSchema.TaggedEnum({
  ...linkMessages,
  Clear: {},
  More: {},
  Menu: { id: Schema.NullOr(Schema.String) },
  /** Rows came, moved or went; `gone` says where those were. */
  Moved: {
    gone: Schema.Array(
      Schema.Struct({ index: Schema.Number, name: Schema.String })
    ),
  },
  Placed: {},
  Manage: {
    name: Schema.String,
    mode: Schema.Literals(["rename", "merge", "delete"]),
  },
});
const Props = Schema.Struct({
  rows: Schema.Array(Row),
  loading: Schema.Boolean,
  empty: Schema.Boolean,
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
    .class("tag-link")
    .children(
      Icon(h, Hash, {
        class: "tag-link-icon",
      }),
      h.span.class("row-title").attr("dir", "auto").children(row.display),
      " ",
      h.span.class("tag-link-count").children(row.count)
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
              "tag-row-menu",
              !active && "tag-row-menu-on-hover"
            ),
        });
        return h.li
          .key(row.name)
          .class("tag-row", active ? "tinted" : "tag-row-solid")
          .children(
            tagLink(h, row),
            trigger.children(Icon(h, Ellipsis, { class: "icon-md" }))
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
              "tag-menu-item",
              value === "delete" && "tag-menu-delete"
            ),
          })
          .children(
            Icon(h, icon, {
              class: value === "delete" ? "icon-md" : "icon-md muted",
            }),
            p[value]
          );
      const menu = m
        .popup(h.div.class(popup))
        .children(
          action("rename", Pencil),
          action("merge", Combine),
          m.separator(h.div.class("menu-separator")),
          action("delete", Trash)
        );
      return h.div.class("no-box").children(
        h.ul
          .class(grid)
          .attrs({ "aria-label": p.list, [LIST_ATTRIBUTE]: "" })
          .children(rows),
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
            .class("tag-skeleton-row")
            .children(
              h.div.class("tag-skeleton-icon"),
              h.div.class("tag-skeleton-name").style({ width }),
              h.div.class("tag-skeleton-count")
            )
        )
      );
  }
  if (p.empty) {
    return h.div
      .class("tags-empty")
      .children(
        h.div
          .class("tags-empty-icon")
          .children(Icon(h, Hash, { class: "icon-lg muted" })),
        h.p.class("medium").children(p.noTags),
        h.p.class("tags-empty-text").children(p.noTagsDescription)
      );
  }
  return h.div.class("tags-failed").children(
    h.p.class("note").children(p.noMatches),
    h.button
      .attr("type", "button")
      .class(buttonVariants({ variant: "outline" }))
      .on("click", Action.Clear())
      .children(p.clear)
  );
}

/** Gives the focus to the row now where a renamed or deleted one was. */
const FocusPlace = Command.make(
  "FocusTagPlace",
  { args: { index: Schema.Number }, mode: "switch" },
  ({ index }) =>
    focusOnceLost(() => {
      const links = document.querySelectorAll<HTMLElement>(
        `[${LIST_ATTRIBUTE}] .tag-link`
      );
      return (
        links[Math.min(index, links.length - 1)] ??
        document.querySelector<HTMLElement>(`[${LIBRARY_SEARCH_ATTRIBUTE}]`)
      );
    }).pipe(Effect.as(Action.Placed()))
);

export const TagList = Html.component({
  name: "TagList",
  props: Props,
  model: Schema.Struct({
    id: Schema.NullOr(Schema.String),
    /** The tag last renamed, merged or deleted. */
    managed: Schema.NullOr(Schema.String),
  }),
  message: Action,
  events: Event,
})
  .make({
    init: () => ({ id: null, managed: null }),
    onPropsChange: (next, prev) => {
      const same =
        next.rows.length === prev.rows.length &&
        next.rows.every((row, i) => row.id === prev.rows[i].id);
      const names = new Set(next.rows.map(({ name }) => name));
      return same
        ? undefined
        : Action.Moved({
            gone: prev.rows.flatMap(({ name }, index) =>
              names.has(name) ? [] : [{ index, name }]
            ),
          });
    },
    update: {
      Approached: ($, message) => $.run(follow(message)),
      Followed: ($, message) => $.run(follow(message)),
      Clear: ($, event) => $.emit(event),
      Manage: ($, event) => $.evolve({ managed: event.name }).emit(event),
      Menu: ($, { id }) => $.evolve({ id }),
      More: ($, event) => $.emit(event),
      Moved: ($, { gone }) => {
        const left = gone.find(({ name }) => name === $.model.managed);
        return left
          ? $.evolve({ id: null, managed: null }).run(
              FocusPlace.make({ index: left.index })
            )
          : $.evolve({ id: null });
      },
      Placed: ($) => $.model,
    },
    view: (h, { id }) =>
      h.div.class("page-body").children(
        h.props.rows.length ? table(h, h.props, id) : fallback(h, h.props),
        h.props.more &&
          h.div.class("tags-more").children(
            h.button
              .attr("type", "button")
              .class(buttonVariants({ size: "sm", variant: "ghost" }), "muted")
              .on("click", Action.More())
              .children(h.props.more)
          )
      ),
  })
  .pipe(Component.provide(navigationCommands));
